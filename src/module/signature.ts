import { CallsiteMap, FunctionType, findProfile } from "./callsite";

/** Functions the pass did not see (for example libc) are treated as `void(void)` and share this group. */
export const LIBRARY_SIGNATURE = "0_-1";

const NO_PARAMS = "nil";
const NO_PARAMS_CODE = -1;
const BUILTIN_TYPES = ["void", "i1", "i8", "i16", "i32", "f16", "f32", "f64", "void*"];

/** Gives each LLVM type name a number. Types not listed above get the next number when first seen. */
export class TypeEncoder {
  private readonly codes = new Map<string, number>(BUILTIN_TYPES.map((type, code) => [type, code]));

  encode(type: string): number {
    if (type === NO_PARAMS) return NO_PARAMS_CODE;
    let code = this.codes.get(type);
    if (code === undefined) {
      code = this.codes.size;
      this.codes.set(type, code);
    }
    return code;
  }

  /** Signature key of a call site's function type, such as `4_4` for `i32 (i32)`. */
  keyOf(type: FunctionType): string {
    return signatureKey(
      this.encode(type.ret),
      type.args.map((arg) => this.encode(arg))
    );
  }
}

export function signatureKey(ret: number, params: number[]): string {
  return `${ret}_${(params.length > 0 ? params : [NO_PARAMS_CODE]).join("_")}`;
}

export interface TableEntry {
  name: string;
  /** 1-based slot in the original table. Function pointer values in the program use this index. */
  originalIndex: number;
}

export interface SignatureGroup {
  key: string;
  members: TableEntry[];
  /** New table indices of the group are `lower` to `upper - 1`. */
  lower: number;
  upper: number;
}

interface EncodedEntry extends TableEntry {
  ret: number;
  params: number[];
}

function compareParams(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Sorts the functions in the table by their source-level signature and gives each
 * signature group a contiguous range of new table indices, starting from 1.
 */
export function groupTableFunctions(
  tableFunctions: string[],
  callsites: CallsiteMap,
  encoder: TypeEncoder
): SignatureGroup[] {
  const originalIndices = new Map<string, number>();
  tableFunctions.forEach((name, slot) => originalIndices.set(name, slot + 1));

  const entries: EncodedEntry[] = [...originalIndices].map(([name, originalIndex]) => {
    const type = findProfile(callsites, name)?.Type ?? { ret: "", args: [] };
    return {
      name,
      originalIndex,
      ret: encoder.encode(type.ret === "" ? "void" : type.ret),
      params: (type.args.length > 0 ? type.args : [NO_PARAMS]).map((arg) => encoder.encode(arg)),
    };
  });
  entries.sort((a, b) => a.ret - b.ret || compareParams(a.params, b.params));

  const groups: SignatureGroup[] = [];
  for (const { name, originalIndex, ret, params } of entries) {
    const key = signatureKey(ret, params);
    let group = groups[groups.length - 1];
    if (group?.key !== key) {
      const lower = group ? group.upper : 1;
      group = { key, members: [], lower, upper: lower };
      groups.push(group);
    }
    group.members.push({ name, originalIndex });
    group.upper++;
  }
  return groups;
}

/** Shuffles the members inside each group and returns `originalIndex -> new index`. */
export function assignTableSlots(
  groups: SignatureGroup[],
  random: () => number
): Map<number, number> {
  const slots = new Map<number, number>();
  for (const group of groups) {
    const offsets = group.members.map((_, i) => i);
    for (let i = offsets.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [offsets[i], offsets[j]] = [offsets[j], offsets[i]];
    }
    group.members.forEach((member, i) => slots.set(member.originalIndex, group.lower + offsets[i]));
  }
  return slots;
}
