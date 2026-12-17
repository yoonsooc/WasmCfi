# WasmCFI

> 웹어셈블리로 컴파일한 모듈(C언어 대상)의 간접호출을 함수 서명 기반 제어 흐름 무결성(CFI)으로 보호합니다.

[English](README.md) | **한국어**

**참고:** 2020년에 작성하고 2021년 3월에 마지막으로 수정한 코드입니다. 아래의 도구 버전과 명령은 그때 기준입니다. 2026년 12월에 도구의 동작은 그대로 두고 TypeScript 코드를 리팩터링하고 테스트를 추가했습니다.

---

## 왜 필요한가

웹어셈블리는 간접호출(`call_indirect`)마다 호출될 함수의 서명을 검사합니다. 그런데 값 타입이 `i32`, `i64`, `f32`, `f64` 네 개뿐입니다. C의 `char`, `short`, `int`, 포인터가 모두 `i32`가 되므로, C에서 서명이 다른 함수들이 웹어셈블리에서는 같은 서명을 갖게 됩니다.

```c
int   func1(int);     // wasm: (i32) -> (i32)
short func2(short);   // wasm: (i32) -> (i32)
char  func3(int);     // wasm: (i32) -> (i32)

int (*fn)(int) = func1;
fn(0);                // wasm은 여기서 func1, func2, func3을 모두 허용
```

메모리를 오염시킬 수 있는 공격자는 `call_indirect`가 쓰는 테이블 인덱스를 바꿔, 웹어셈블리 서명만 같은 아무 함수나 호출할 수 있습니다(함수 재사용 공격). WasmCFI는 원본 소스의 타입으로 만든 서명을 기준으로 간접호출을 검사합니다. 그래서 위 예에서 `fn`은 `func1`만 부를 수 있습니다.

**위협 모델.** 공격자는 모듈 안의 메모리 취약점으로 테이블 인덱스를 덮어쓸 수 있다고 가정합니다. 코드 주입과 반환 주소 공격은 웹어셈블리가 이미 막기 때문에 다루지 않습니다. 메모리 취약점 자체를 막는 것도 범위 밖입니다.

## 동작 방식

```mermaid
flowchart LR
    src[target.c] -->|emcc -emit-llvm| bc[target.bc]
    bc -->|"opt + FuncProfiler"| cs[target.callsite]
    src -->|emcc| wasm[target.wasm]
    wasm -->|wasm2wat| wat[target.wat]
    wat --> gen[Wasmcfigen]
    cs --> gen
    gen --> iwat[계측된 target.wat]
    iwat -->|wat2wasm| out[계측된 target.wasm]
```

1. **서명 추출** (`src/Pass/FuncProfiler.cpp`). LLVM 함수 패스가 함수마다 반환 타입과 인자 타입, 그리고 그 함수 안에 있는 간접호출 각각의 함수 타입을 출력합니다. LLVM IR에는 웹어셈블리와 달리 `i8`, `i16`, `i32`와 포인터 타입이 구분되어 남아 있습니다.
2. **그룹 묶기.** 테이블의 `elem` 세그먼트에 있는 함수(간접호출 대상이 될 수 있는 함수)를 서명으로 정렬하고, 서명 그룹마다 연속된 새 테이블 인덱스 구간을 줍니다. 그룹 안의 순서는 무작위로 섞습니다.
3. **테이블 재배치.** `elem` 세그먼트를 새 인덱스 순서로 바꾸고, 매핑 테이블(원래 인덱스 → 새 인덱스)을 data 세그먼트로 추가합니다.
4. **코드 계측.** 모든 `call_indirect` 앞에 `check_index_range(lower, upper, new_index)` 호출을 넣습니다. 범위는 그 호출 지점에서 허용하는 서명 그룹의 범위입니다. 검사가 끝나면 새 인덱스로 호출합니다.

   ```wat
   global.set 2                    ;; 원래 인덱스 보관
   i32.const <lower>               ;; 허용된 서명 그룹의 범위
   i32.const <upper>
   global.get 2
   i32.const 1 i32.sub i32.const 4 i32.mul
   i32.load offset=65535           ;; 원래 인덱스 -> 새 인덱스
   call $check_index_range         ;; 새 인덱스가 [lower, upper) 밖이면 종료
   global.get 2
   i32.const 1 i32.sub i32.const 4 i32.mul
   i32.load offset=65535
   call_indirect                   ;; 재배치된 테이블로 호출
   ```

   검사 코드를 호출 지점마다 인라인하지 않고 함수 하나로 두어 코드 크기 증가를 줄였습니다.

---

## 저장소 구성

| 경로 | 내용 |
|---|---|
| `src/Pass/FuncProfiler.cpp` | 함수 서명과 간접호출 지점을 JSON으로 stderr에 쓰는 LLVM 패스 |
| `src/Pass/CMakeLists.txt` | LLVM 소스 트리 안에서 패스를 빌드하는 설정 |
| `src/module/Wasmcfigen.ts` | CLI. `wasm2wat`, `wat2wasm`을 실행하고 파일을 읽고 씀 |
| `src/module/instrument.ts` | 파일 입출력 없이 `.wat` 텍스트를 계측 (`instrumentWat`, `reshuffleWat`) |
| `src/module/signature.ts` | LLVM 타입에 번호를 매기고, 테이블 함수를 서명별로 묶고, 새 테이블 인덱스를 배정 |
| `src/module/wat.ts` | `.wat` 파일의 `elem` 세그먼트, 함수 블록, data 세그먼트를 읽고 고침 |
| `src/module/callsite.ts` | 패스 출력의 타입과 파서 |
| `tests/` | 예제 모듈을 [wabt.js](https://github.com/AssemblyScript/wabt.js)로 조립해 Node.js에서 실행하는 테스트 |

## 준비물

- Linux
- [Emscripten SDK](https://emscripten.org/) (`emcc`)와 [WABT](https://github.com/WebAssembly/wabt) (`wasm2wat`, `wat2wasm`)
- 패스를 포함해 소스에서 빌드한 LLVM `opt`. 패스는 LLVM 12 기준으로 작성했고, 이 버전의 `opt`는 기본으로 legacy 패스를 실행합니다. LLVM 13부터는 새 pass manager가 기본이라 `-enable-new-pm=0`이 필요할 수 있고, 최근 버전에서는 패스를 새 pass manager로 옮겨야 합니다.
- Node.js 18 이상, npm

## 사용법

### 1. C 코드에 범위 검사 함수 넣기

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

WasmCFI는 이 함수를 부르는 코드만 넣으므로, 함수 자체는 프로그램과 함께 컴파일되어 있어야 합니다.

### 2. LLVM 패스 빌드

`src/Pass`를 `{LLVM 소스}/lib/Transforms/` 아래(예: `FuncProfiler/`)에 복사하고, `lib/Transforms/CMakeLists.txt`에 `add_subdirectory(FuncProfiler)`를 추가한 뒤 LLVM을 빌드합니다.

`CMakeLists.txt`는 `Fprofiler.cpp`와 `Fprofiler.exports`를 가리키지만, 저장소의 파일 이름은 `FuncProfiler.*`입니다. 한쪽 이름을 바꿔 맞춰 주세요. 라이브러리는 `add_llvm_library`의 이름을 따라 `{build}/lib/LLVMFprofiler.so`로 만들어집니다.

### 3. LLVM 비트코드와 호출 지점 파일 만들기

```sh
emcc -g2 -O0 -emit-llvm -c target.c -o target.bc
opt -load {build}/lib/LLVMFprofiler.so -funcprofiler target.bc -disable-output 2> target.callsite
```

- `-g2 -O0`을 써야 wasm 결과물에 함수 이름이 남습니다. WasmCFI는 `.wat` 파일의 함수와 패스 출력을 이름으로 맞춥니다.
- `target.callsite`에는 함수마다 타입과 그 안의 간접호출 타입이 들어 있습니다.

  ```json
  "main" : {
    "Type": { "ret" : "i32", "args" : [] },
    "Calls": [ {"ret" : "i32", "args" : ["i32"]} ]
  }
  ```

### 4. wasm으로 컴파일

```sh
emcc -g2 -O0 target.c -s EXPORTED_FUNCTIONS="['_main', '_check_index_range']" -o target.html
```

출력 확장자(`html`, `js`, `mjs`, `wasm`)에 따라 `emcc`가 만드는 결과물이 달라집니다. 계측 전에는 `check_index_range`를 부르는 곳이 없으므로, export하지 않으면 `emcc`가 지웁니다.

### 5. WasmCFI 실행

```sh
npm install && npm run build    # src/module을 dist/로 컴파일
node dist/Wasmcfigen.js <wabt/bin 경로> target.callsite target.wat
```

- `target.wat`는 `target.wasm`과 같은 디렉터리의 경로로 주고, 파일이 아직 없어야 합니다. WasmCFI가 `wasm2wat`로 만들고 계측한 뒤 `wat2wasm`으로 `target.wasm`을 덮어씁니다.
- 실행이 끝나면 서명 그룹마다 범위(`LB`, `UB`)와, 소속 함수별 원래 테이블 인덱스와 새 인덱스를 출력합니다.
- 다시 계측하려면 `target.wasm`을 새로 빌드하고 `target.wat`를 지운 뒤 실행하세요 (한계의 재실행 항목 참고).

## 테스트

```sh
npm test
```

테스트에는 Emscripten과 WABT가 필요 없습니다. `wasm2wat` 출력 형식으로 쓴 작은 모듈 `tests/fixtures/sample.wat`를 계측한 뒤 조립해서 실행합니다. 계측 전에는 예제의 `i32 (i32)` 호출 지점이 C 반환 타입이 `short`, `char`인 함수까지 부를 수 있습니다. 계측 후에는 그 호출이 trap으로 멈추고, 허용된 호출은 그대로 동작합니다.

---

## 한계

연구용 프로토타입입니다.

- **C만 지원.** 서명은 C 소스에서만 추출합니다.
- **디버그, 비최적화 빌드 전제.** wasm에 함수 이름이 남아야 합니다(`-g2 -O0`).
- **고정된 배치 가정.** 매핑 테이블을 선형 메모리 `65535`번지에 두고, 임시 저장용 global을 2번으로 가정합니다. 둘 다 코드에 고정되어 있어 다른 프로그램에서는 `emcc`가 만든 것과 겹칠 수 있습니다.
- **호출 지점 순서.** 패스가 기록한 간접호출을 함수 안의 `call_indirect`에 순서대로 대응시킵니다. `-O0`이 그 순서를 유지한다는 가정에 기댑니다.
- **라이브러리 코드.** 패스 출력에 없는 함수(예: Emscripten의 libc)는 거친 그룹 하나로 묶이고, 그 안의 간접호출은 그 그룹 기준으로만 검사합니다. 라이브러리가 사용자 코드를 콜백으로 부르면 막힐 수 있습니다.
- **계측 밖의 테이블 접근.** 테이블을 재배치하므로, 계측되지 않은 `call_indirect`나 원래 인덱스로 테이블을 읽는 JavaScript는 바뀐 배치를 보게 됩니다.
- **계측된 `.wat` 재실행.** 이미 계측된 `.wat`를 넣으면 재배치된 `elem` 세그먼트를 기준으로 매핑을 다시 만들지만, 프로그램 안의 함수 포인터 값은 처음 인덱스 그대로입니다. 새로 빌드한 결과에서 시작하세요.
- **텍스트 수준 수정.** `.wat` 파일을 정규식으로 고치므로 `wasm2wat` 출력 형식이 바뀌면 깨질 수 있습니다.
- **서명 정밀도.** LLVM IR에서도 `int`와 `long`(wasm32에서 둘 다 32비트), 부호 있는 타입과 없는 타입, `char*`와 `void*`는 같은 타입입니다. LLVM 15부터는 모든 포인터가 `ptr` 하나로 표현됩니다.

매핑 테이블이 선형 메모리에 있으므로 공격자가 이것도 덮어쓸 수 있습니다. 다만 범위는 코드에 상수로 들어가 있고 검사와 호출이 같은 항목을 읽기 때문에, 호출은 여전히 허용된 서명 그룹 안에 머뭅니다.

## 라이선스

MIT (`package.json` 참고).
