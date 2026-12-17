import { CallsiteMap, findProfile } from "./callsite";
import {
  LIBRARY_SIGNATURE,
  SignatureGroup,
  TypeEncoder,
  assignTableSlots,
  groupTableFunctions,
} from "./signature";
import {
  appendModuleFields,
  encodeI32Array,
  mapFunctionBlocks,
  readTableFunctions,
  replaceIndirectCalls,
  replaceLastDataSegment,
  writeTableFunctions,
} from "./wat";

export interface InstrumentOptions {
  /** Random source for shuffling indices inside a signature group. */
  random?: () => number;
  /** Linear memory address of the mapping table (original index -> new index). */
  mappingOffset?: number;
  /** Index of the global appended to the module, used to keep the original index. */
  scratchGlobal?: number;
  /** Name of the range check function compiled into the module. */
  checkFunction?: string;
}

export interface InstrumentResult {
  wat: string;
  groups: SignatureGroup[];
  /** New table index of each function, keyed by its original index. */
  slots: Map<number, number>;
}

const DEFAULTS: Required<InstrumentOptions> = {
  random: Math.random,
  mappingOffset: 65535,
  scratchGlobal: 2,
  checkFunction: "check_index_range",
};

/** An instrumented module ends with the scratch global that `instrumentWat` appends. */
export function isInstrumented(wat: string): boolean {
  const lastLine = wat.trimEnd().split("\n").pop() ?? "";
  return /\(global.*\)/.test(lastLine);
}

/**
 * Adds signature range checks before every `call_indirect` of a `.wat` file that was
 * printed by `wasm2wat` and has not been instrumented yet.
 */
export function instrumentWat(
  wat: string,
  callsites: CallsiteMap,
  options: InstrumentOptions = {}
): InstrumentResult {
  const config = { ...DEFAULTS, ...options };
  // Call-site types must be encoded with the same numbers as the table functions.
  const encoder = new TypeEncoder();
  const { groups, slots, wat: reordered } = reorderTable(wat, callsites, config.random, encoder);

  const groupsByKey = new Map(groups.map((group) => [group.key, group]));
  const library = groupsByKey.get(LIBRARY_SIGNATURE);
  if (library === undefined) {
    throw new Error(`No table function falls in the library group (${LIBRARY_SIGNATURE})`);
  }

  const instrumented = mapFunctionBlocks(reordered, (name, block) => {
    const profile = findProfile(callsites, name);
    if (profile === undefined) {
      return replaceIndirectCalls(block, (_, indent) => rangeCheck(library, indent, config));
    }
    return replaceIndirectCalls(block, (position, indent) => {
      const call = profile.Calls[position];
      if (call === undefined) return undefined;
      const group = groupsByKey.get(encoder.keyOf(call)) ?? library;
      return rangeCheck(group, indent, config);
    });
  });

  const tableSize = slots.size;
  return {
    groups,
    slots,
    wat: appendModuleFields(instrumented, [
      `(data (i32.const ${config.mappingOffset}) "${mappingTable(slots)}")`,
      `(global (mut i32) (i32.const ${config.mappingOffset + 4 * tableSize}))`,
    ]),
  };
}

/**
 * Shuffles the indices of an already instrumented `.wat` again and rewrites the table and
 * the mapping table. The groups are rebuilt from the reordered table, so the new mapping
 * does not match the original function pointer values (see the README).
 */
export function reshuffleWat(
  wat: string,
  callsites: CallsiteMap,
  options: InstrumentOptions = {}
): InstrumentResult {
  const config = { ...DEFAULTS, ...options };
  const { groups, slots, wat: reordered } = reorderTable(
    wat,
    callsites,
    config.random,
    new TypeEncoder()
  );
  return { groups, slots, wat: replaceLastDataSegment(reordered, mappingTable(slots)) };
}

function reorderTable(
  wat: string,
  callsites: CallsiteMap,
  random: () => number,
  encoder: TypeEncoder
): InstrumentResult {
  const groups = groupTableFunctions(readTableFunctions(wat), callsites, encoder);
  const slots = assignTableSlots(groups, random);

  const newTable: string[] = [];
  for (const { members } of groups) {
    for (const { name, originalIndex } of members) {
      newTable[(slots.get(originalIndex) as number) - 1] = name;
    }
  }
  return { groups, slots, wat: writeTableFunctions(wat, newTable) };
}

function mappingTable(slots: Map<number, number>): string {
  const byOriginalIndex = [...slots].sort(([a], [b]) => a - b).map(([, slot]) => slot);
  return encodeI32Array(byOriginalIndex);
}

/** Instructions that replace one `call_indirect`, which keeps its `(type N)` operand. */
function rangeCheck(
  group: SignatureGroup,
  indent: string,
  config: Required<InstrumentOptions>
): string {
  const loadNewIndex = [
    `global.get ${config.scratchGlobal}`,
    "i32.const 1",
    "i32.sub",
    "i32.const 4",
    "i32.mul",
    `i32.load offset=${config.mappingOffset}`,
  ];
  return [
    `global.set ${config.scratchGlobal}`,
    `i32.const ${group.lower}`,
    `i32.const ${group.upper}`,
    ...loadNewIndex,
    `call $${config.checkFunction}`,
    ...loadNewIndex,
    "call_indirect",
  ]
    .map((line) => indent + line)
    .join("\n");
}
