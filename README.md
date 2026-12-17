# WasmCFI

> Signature-based control-flow integrity (CFI) for indirect calls in WebAssembly modules compiled(from C).

**English** | [한국어](README-KO.md)

**Note:** Written in 2020 and last updated in March 2021. The toolchain versions and commands below reflect that time. In December 2026 the TypeScript code was refactored and tests were added, without changing what the tool does.

---

## Why

WebAssembly checks the callee's signature at every indirect call (`call_indirect`), but it has only four value types: `i32`, `i64`, `f32` and `f64`. C types such as `char`, `short`, `int` and pointers all become `i32`, so functions with different C signatures share one WebAssembly signature.

```c
int   func1(int);     // wasm: (i32) -> (i32)
short func2(short);   // wasm: (i32) -> (i32)
char  func3(int);     // wasm: (i32) -> (i32)

int (*fn)(int) = func1;
fn(0);                // wasm accepts func1, func2 and func3 here
```

An attacker who can corrupt memory can change the table index that a `call_indirect` uses and call any function with the same WebAssembly signature (a function reuse attack). WasmCFI checks indirect calls against signatures built from the original source types, so `fn` above can only reach `func1`.

**Threat model.** The attacker can overwrite table indices through memory bugs in the module. Code injection and return-address attacks are out of scope because WebAssembly already prevents them. Preventing the memory bugs themselves is also out of scope.

## How it works

```mermaid
flowchart LR
    src[target.c] -->|emcc -emit-llvm| bc[target.bc]
    bc -->|"opt + FuncProfiler"| cs[target.callsite]
    src -->|emcc| wasm[target.wasm]
    wasm -->|wasm2wat| wat[target.wat]
    wat --> gen[Wasmcfigen]
    cs --> gen
    gen --> iwat[instrumented target.wat]
    iwat -->|wat2wasm| out[instrumented target.wasm]
```

1. **Signature extraction** (`src/Pass/FuncProfiler.cpp`). An LLVM function pass prints, for every function, its return and parameter types and the function type of each indirect call inside it. LLVM IR keeps `i8`, `i16`, `i32` and pointer types apart, which WebAssembly does not.
2. **Grouping.** Functions in the table's `elem` segment (the possible indirect-call targets) are sorted by signature, and each signature group gets a contiguous range of new table indices. The order inside a group is shuffled.
3. **Rewriting the table.** The `elem` segment is reordered by the new indices, and a mapping table (original index → new index) is added as a data segment.
4. **Instrumentation.** Before every `call_indirect`, WasmCFI inserts a call to `check_index_range(lower, upper, new_index)` with the range of the signature group allowed at that call site, then calls through the new index:

   ```wat
   global.set 2                    ;; keep the original index
   i32.const <lower>               ;; range of the allowed signature group
   i32.const <upper>
   global.get 2
   i32.const 1 i32.sub i32.const 4 i32.mul
   i32.load offset=65535           ;; original index -> new index
   call $check_index_range         ;; exits if new index is outside [lower, upper)
   global.get 2
   i32.const 1 i32.sub i32.const 4 i32.mul
   i32.load offset=65535
   call_indirect                   ;; call through the reordered table
   ```

   The check is one shared function rather than inlined code, which keeps the code size overhead small.

---

## Repository layout

| Path | What it is |
|---|---|
| `src/Pass/FuncProfiler.cpp` | LLVM pass that writes function signatures and indirect call sites as JSON to stderr |
| `src/Pass/CMakeLists.txt` | Build file for the pass inside the LLVM source tree |
| `src/module/Wasmcfigen.ts` | CLI: runs `wasm2wat` and `wat2wasm` and reads and writes the files |
| `src/module/instrument.ts` | Instruments `.wat` text without file I/O (`instrumentWat`, `reshuffleWat`) |
| `src/module/signature.ts` | Numbers LLVM types, groups table functions by signature, assigns new table indices |
| `src/module/wat.ts` | Reads and rewrites the `elem` segment, function blocks and data segments of a `.wat` file |
| `src/module/callsite.ts` | Types and parser for the pass output |
| `tests/` | Tests that assemble a sample module with [wabt.js](https://github.com/AssemblyScript/wabt.js) and run it in Node.js |

## Requirements

- Linux
- [Emscripten SDK](https://emscripten.org/) (`emcc`) and [WABT](https://github.com/WebAssembly/wabt) (`wasm2wat`, `wat2wasm`)
- LLVM `opt` built from source together with the pass. The pass was written for LLVM 12, where `opt` runs legacy passes by default. LLVM 13 and later default to the new pass manager, so you may need `-enable-new-pm=0`, and recent releases need the pass ported to the new pass manager.
- Node.js 18 or later, with npm

## Usage

### 1. Add the range checker to your C code

```c
#include <stdio.h>
#include <stdlib.h>

void check_index_range(int lowerbound, int upperbound, int table_index) {
  if (lowerbound > table_index || table_index >= upperbound) {
    printf("Runtime Error: Out Of Signature Range");
    exit(-1);
  }
}
```

WasmCFI only inserts calls to this function, so it has to be compiled with the program.

### 2. Build the LLVM pass

Copy `src/Pass` into `{LLVM source}/lib/Transforms/` (for example as `FuncProfiler/`), add `add_subdirectory(FuncProfiler)` to `lib/Transforms/CMakeLists.txt`, and build LLVM.

`CMakeLists.txt` refers to `Fprofiler.cpp` and `Fprofiler.exports`, while the files in this repository are named `FuncProfiler.*`. Rename one side so they match. The library is built as `{build}/lib/LLVMFprofiler.so`, after the name in `add_llvm_library`.

### 3. Get LLVM bitcode and the call-site file

```sh
emcc -g2 -O0 -emit-llvm -c target.c -o target.bc
opt -load {build}/lib/LLVMFprofiler.so -funcprofiler target.bc -disable-output 2> target.callsite
```

- `-g2 -O0` keeps function names in the wasm output. WasmCFI matches functions in the `.wat` file to the pass output by name.
- `target.callsite` holds each function's type and the types of its indirect calls:

  ```json
  "main" : {
    "Type": { "ret" : "i32", "args" : [] },
    "Calls": [ {"ret" : "i32", "args" : ["i32"]} ]
  }
  ```

### 4. Compile to wasm

```sh
emcc -g2 -O0 target.c -s EXPORTED_FUNCTIONS="['_main', '_check_index_range']" -o target.html
```

The output extension (`html`, `js`, `mjs`, `wasm`) decides what `emcc` generates. Nothing calls `check_index_range` before instrumentation, so it must be exported or `emcc` removes it.

### 5. Run WasmCFI

```sh
npm install && npm run build    # compiles src/module to dist/
node dist/Wasmcfigen.js <path to wabt/bin> target.callsite target.wat
```

- Give the path where `target.wat` should be, in the same directory as `target.wasm`, and make sure the file does not exist yet. WasmCFI creates it with `wasm2wat`, instruments it, and overwrites `target.wasm` with `wat2wasm`.
- The tool prints each signature group with its range (`LB`, `UB`) and, for each member function, its original and new table index.
- To instrument again, rebuild `target.wasm` and delete `target.wat` first (see the re-run item under Limitations).

## Tests

```sh
npm test
```

The tests do not need Emscripten or WABT. They instrument `tests/fixtures/sample.wat`, a small module written in the `wasm2wat` layout, then assemble and run it. Without WasmCFI, an `i32 (i32)` call site in the sample can call functions whose C return types are `short` and `char`. After instrumentation, those calls trap and the allowed call still works.

---

## Limitations

This is a research prototype.

- **C only.** Signatures are extracted from C sources only.
- **Debug, unoptimized builds.** Function names must survive in the wasm (`-g2 -O0`).
- **Hard-coded layout.** The mapping table is placed at linear memory address `65535`, and the scratch global is assumed to be global index `2`. Both may collide with what `emcc` generates for other programs.
- **Call-site order.** Indirect calls recorded by the pass are matched to the `call_indirect` instructions of a function in order, which relies on `-O0` keeping that order.
- **Library code.** Functions missing from the pass output (for example Emscripten's libc) go into one coarse group, and their indirect calls are checked against that group only. A library that calls back into user code can be rejected.
- **Table access outside instrumented code.** The table is reordered, so a `call_indirect` that was not instrumented, or JavaScript that reads the table by original index, sees the new layout.
- **Re-running on an instrumented `.wat`.** When the `.wat` was already instrumented, the tool rebuilds the mapping from the reordered `elem` segment, while function pointer values in the program still hold the original indices. Start from a fresh build instead.
- **Text-level rewriting.** The `.wat` file is edited with regular expressions, so changes in the `wasm2wat` output format can break it.
- **Signature precision.** LLVM IR still gives `int` and `long` (both 32-bit on wasm32), signed and unsigned types, and `char*` and `void*` the same type. Since LLVM 15 all pointers share a single `ptr` type.

The mapping table lives in linear memory, so an attacker could overwrite it too. The bounds are constants in the code, and the check and the call read the same entry, so the call still stays inside the allowed signature group.

## License

MIT (see `package.json`).
