(module
  (type (;0;) (func (param i32) (result i32)))
  (type (;1;) (func (param i32 i32 i32)))
  (type (;2;) (func))
  (type (;3;) (func (param i32 i32) (result i32)))
  (type (;4;) (func (param i32)))
  (func $func1 (type 0) (param i32) (result i32)
    local.get 0
    i32.const 1
    i32.add)
  (func $func2 (type 0) (param i32) (result i32)
    local.get 0
    i32.const 2
    i32.add)
  (func $func3 (type 0) (param i32) (result i32)
    local.get 0
    i32.const 3
    i32.add)
  (func $func4 (type 0) (param i32) (result i32)
    local.get 0
    i32.const 4
    i32.add)
  (func $call_fn (type 3) (param i32 i32) (result i32)
    local.get 0
    local.get 1
    call_indirect (type 0))
  (func $check_index_range (type 1) (param i32 i32 i32)
    local.get 0
    local.get 2
    i32.gt_s
    local.get 2
    local.get 1
    i32.ge_s
    i32.or
    if  ;; label = @1
      unreachable
    end)
  (func $lib_noop (type 2)
    nop)
  (func $lib_dispatch (type 4) (param i32)
    local.get 0
    call_indirect (type 2))
  (table (;0;) 6 6 funcref)
  (memory (;0;) 2)
  (global (;0;) (mut i32) (i32.const 66560))
  (global (;1;) i32 (i32.const 1024))
  (export "memory" (memory 0))
  (export "call_fn" (func $call_fn))
  (export "lib_dispatch" (func $lib_dispatch))
  (elem (;0;) (i32.const 1) func $func1 $func2 $func3 $func4 $lib_noop)
  (data (;0;) (i32.const 1024) "wasmcfi\00"))
