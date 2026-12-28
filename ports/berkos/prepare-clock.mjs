// In the pinned Blood runtime std.perf.now_ns lowers to a constant zero on
// wasm32. Use the platform Clock service and supply its WASI clock import.
import { readFileSync, writeFileSync } from 'node:fs'
const path = 'std/perf.blood'
const src = readFileSync(path,'utf8')
const original = 'pub fn std.perf.now_ns() -> u64 = @intrinsic("now_ns");'
if (src.split(original).length !== 2) throw Error('Unexpected Blood clock implementation.')
writeFileSync(path,src.replace(original,`pub fn std.perf.now_ns() -> u64 {
    provide { std.sys.Clock.Live } { std.sys.Clock.now() }
}`))
