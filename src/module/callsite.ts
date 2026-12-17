/** LLVM IR type names of one function or of one indirect call, as printed by the FuncProfiler pass. */
export interface FunctionType {
  ret: string;
  args: string[];
}

export interface FunctionProfile {
  Type: FunctionType;
  /** Function type of every indirect call inside the function, in instruction order. */
  Calls: FunctionType[];
}

export type CallsiteMap = Record<string, FunctionProfile>;

/** The pass prints `"name": {...}` entries separated by commas, without the enclosing braces. */
export function parseCallsiteFile(text: string): CallsiteMap {
  return JSON.parse(`{${text}}`);
}

export function findProfile(callsites: CallsiteMap, name: string): FunctionProfile | undefined {
  return Object.prototype.hasOwnProperty.call(callsites, name) ? callsites[name] : undefined;
}
