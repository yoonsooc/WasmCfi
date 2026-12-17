/*
 * Text helpers for `.wat` files in the layout that `wasm2wat` prints for `emcc -g2 -O0` output:
 * one instruction per line, function names kept, and a single-line `(elem ...)` segment.
 */

const ELEM_SEGMENT = /\(elem.*\)/;
const ELEM_FUNCTIONS = /func (.*)\)$/;
/** One `(func $name ...)` block, up to the parenthesis that closes it. */
const FUNCTION_BLOCK = /\(func \$(.)*\n(\s*([^)(]*?)\(([^)(]+?)\)|\s*([^)(]*?))*([^)(]*?)\)/gm;
const FUNCTION_NAME = /\(func \$([\w|]*)/;
const DATA_SEGMENT = /\(data.*\)/g;
const QUOTED = /"(.*?)"/;

function firstElemSegment(wat: string): { segment: string; functions: string } {
  const segment = wat.match(ELEM_SEGMENT)?.[0];
  const functions = segment?.match(ELEM_FUNCTIONS)?.[1];
  if (segment === undefined || functions === undefined) {
    throw new Error("No (elem ... func ...) segment found in the .wat file");
  }
  return { segment, functions };
}

/** Names of the functions in the table, in table order, without the leading `$`. */
export function readTableFunctions(wat: string): string[] {
  return firstElemSegment(wat)
    .functions.split(" ")
    .map((name) => name.replace(/^\$/, ""));
}

export function writeTableFunctions(wat: string, names: string[]): string {
  const { segment, functions } = firstElemSegment(wat);
  const newSegment = segment.replace(functions, names.map((name) => `$${name}`).join(" "));
  return wat.replace(segment, () => newSegment);
}

/** Calls `transform` for every function block and puts its result back in place. */
export function mapFunctionBlocks(
  wat: string,
  transform: (name: string, block: string) => string
): string {
  return wat.replace(FUNCTION_BLOCK, (block) => {
    const name = block.match(FUNCTION_NAME)?.[1] ?? "";
    return transform(name, block);
  });
}

/**
 * Replaces the `call_indirect` instructions of a block in order. `replacement` gets the
 * position of the instruction in the block and its indentation, and returns the new lines
 * or `undefined` to leave the instruction as it is.
 */
export function replaceIndirectCalls(
  block: string,
  replacement: (position: number, indent: string) => string | undefined
): string {
  let position = 0;
  return block.replace(/^([ \t]*)call_indirect/gm, (match, indent: string) => {
    return replacement(position++, indent) ?? match;
  });
}

/** Encodes numbers as 4-byte little-endian values in WAT string syntax, such as `\05\00\00\00`. */
export function encodeI32Array(values: number[]): string {
  return values
    .map((value) =>
      [0, 8, 16, 24]
        .map((shift) => `\\${((value >>> shift) & 0xff).toString(16).padStart(2, "0")}`)
        .join("")
    )
    .join("");
}

/** Replaces the contents of the last data segment, where the mapping table is kept. */
export function replaceLastDataSegment(wat: string, contents: string): string {
  const segments = wat.match(DATA_SEGMENT);
  const last = segments?.[segments.length - 1];
  const quoted = last?.match(QUOTED)?.[0];
  if (last === undefined || quoted === undefined) {
    throw new Error("No data segment found in the instrumented .wat file");
  }
  return wat.replace(last, () => last.replace(quoted, () => `"${contents}"`));
}

/** Appends module fields before the parenthesis that closes the module. */
export function appendModuleFields(wat: string, fields: string[]): string {
  const body = wat.trimEnd().replace(/\)$/, "");
  return `${body}\n${fields.map((field) => `  ${field}`).join("\n")})\n`;
}
