import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'

const module = await WebAssembly.compile(await readFile(process.argv[2]))
const clock = '__wasi_clock_time_get'
assert.deepEqual(WebAssembly.Module.imports(module),[{module:'env',name:clock,kind:'function'}])
let stamp = 4000000123n
const {exports:wasm} = new WebAssembly.Instance(module,{env:{
  [clock](id,precision,dest){
    assert.equal(id,1)
    const memory = new DataView(wasm.memory.buffer,dest>>>0,8)
    memory.setBigUint64(0,stamp,true)
    return 0
  },
}})
wasm.__wasm_call_ctors?.()
assert.equal(wasm.sample(),stamp)
stamp+=21654321n
assert.equal(wasm.sample(),stamp)
console.log('Blood observes host monotonic time in nanoseconds.')
