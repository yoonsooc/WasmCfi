// Run with `npm test`. Builds the TypeScript sources first and loads them from dist/.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const wabtInit = require("wabt");
const { parseCallsiteFile, instrumentWat, isInstrumented } = require("../dist/Wasmcfigen");
const { encodeI32Array } = require("../dist/wat");

const fixture = (name) => fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");
const sampleWat = fixture("sample.wat");
const callsites = parseCallsiteFile(fixture("sample.callsite"));

// Table slots of the sample before instrumentation: func1..func4 are 1..4, lib_noop is 5.
const FUNC1 = 1;
const FUNC2 = 2;
const FUNC3 = 3;
const LIB_NOOP = 5;

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

async function load(wat) {
  const wabt = await wabtInit();
  const module = wabt.parseWat("sample.wat", wat);
  module.resolveNames();
  module.validate();
  const { instance } = await WebAssembly.instantiate(module.toBinary({}).buffer, {});
  return instance.exports;
}

test("without WasmCFI, an i32 (i32) call site reaches functions with other C signatures", async () => {
  const { call_fn } = await load(sampleWat);
  assert.equal(call_fn(10, FUNC1), 11);
  assert.equal(call_fn(10, FUNC2), 12);
  assert.equal(call_fn(10, FUNC3), 13);
});

test("groups table functions by source signature into contiguous ranges", () => {
  const { groups } = instrumentWat(sampleWat, callsites, { random: seededRandom(1) });
  assert.deepEqual(
    groups.map(({ key, lower, upper, members }) => [key, lower, upper, members.map((m) => m.name).sort()]),
    [
      ["0_-1", 1, 2, ["lib_noop"]],
      ["2_4", 2, 3, ["func3"]],
      ["3_3", 3, 5, ["func2", "func4"]],
      ["4_4", 5, 6, ["func1"]],
    ]
  );
});

test("instrumented calls reach only functions of the allowed signature", async () => {
  for (let seed = 0; seed < 50; seed++) {
    const { wat } = instrumentWat(sampleWat, callsites, { random: seededRandom(seed) });
    const { call_fn, lib_dispatch } = await load(wat);

    assert.equal(call_fn(10, FUNC1), 11, `seed ${seed}`);
    assert.throws(() => call_fn(10, FUNC2), WebAssembly.RuntimeError, `seed ${seed}`);
    assert.throws(() => call_fn(10, FUNC3), WebAssembly.RuntimeError, `seed ${seed}`);

    // Code the pass did not see is checked against the library group.
    assert.equal(lib_dispatch(LIB_NOOP), undefined, `seed ${seed}`);
    assert.throws(() => lib_dispatch(FUNC1), WebAssembly.RuntimeError, `seed ${seed}`);
  }
});

test("detects an instrumented module", () => {
  const { wat } = instrumentWat(sampleWat, callsites);
  assert.equal(isInstrumented(sampleWat), false);
  assert.equal(isInstrumented(wat), true);
});

test("encodes the mapping table as little-endian i32 values", () => {
  assert.equal(encodeI32Array([5, 256]), "\\05\\00\\00\\00\\00\\01\\00\\00");
});
