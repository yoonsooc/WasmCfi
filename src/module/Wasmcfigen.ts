#!/usr/bin/env node
/*
 * Usage: node dist/Wasmcfigen.js <path to wabt/bin> <target.callsite> <target.wat>
 *
 * Converts target.wasm next to target.wat into text with wasm2wat (when target.wat does not
 * exist yet), instruments it, and writes target.wasm back with wat2wasm.
 */
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { parseCallsiteFile } from "./callsite";
import { InstrumentResult, instrumentWat, isInstrumented, reshuffleWat } from "./instrument";

export { parseCallsiteFile } from "./callsite";
export { instrumentWat, isInstrumented, reshuffleWat } from "./instrument";
export type { InstrumentOptions, InstrumentResult } from "./instrument";

function run(wabtBin: string, callsitePath: string, watPath: string): InstrumentResult {
  const { dir, name } = path.parse(watPath);
  const wasmPath = path.join(dir, `${name}.wasm`);

  if (!fs.existsSync(watPath)) {
    execFileSync(path.join(wabtBin, "wasm2wat"), [wasmPath, "-o", watPath]);
  }
  const wat = fs.readFileSync(watPath, "utf8");
  const callsites = parseCallsiteFile(fs.readFileSync(callsitePath, "utf8"));

  let result: InstrumentResult;
  if (isInstrumented(wat)) {
    console.log(`${watPath} is already instrumented. Reshuffling the table and the mapping table.`);
    result = reshuffleWat(wat, callsites);
  } else {
    console.log(`Instrumenting ${watPath}`);
    result = instrumentWat(wat, callsites);
  }

  fs.writeFileSync(watPath, result.wat, "utf8");
  execFileSync(path.join(wabtBin, "wat2wasm"), [watPath, "-o", wasmPath]);
  return result;
}

function formatGroups({ groups, slots }: InstrumentResult): string {
  return groups
    .map((group) => {
      const header = `${group.key}  LB: ${group.lower}, UB: ${group.upper}, count: ${group.members.length}`;
      const members = group.members.map(
        ({ name, originalIndex }) => `  ${name}: ${originalIndex} -> ${slots.get(originalIndex)}`
      );
      return [header, ...members].join("\n");
    })
    .join("\n");
}

function main(args: string[]): void {
  if (args.length !== 3) {
    console.error("Usage: node dist/Wasmcfigen.js <path to wabt/bin> <target.callsite> <target.wat>");
    process.exitCode = 1;
    return;
  }
  try {
    const [wabtBin, callsitePath, watPath] = args;
    console.log(formatGroups(run(wabtBin, callsitePath, watPath)));
  } catch (err) {
    console.error("WasmCFI failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  main(process.argv.slice(2));
}
