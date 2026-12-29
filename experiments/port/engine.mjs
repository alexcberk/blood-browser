import { streamImports } from './streams.mjs'
import { displayGPU } from './device.mjs'
import { driverSource } from './graphics.mjs'
import { encode } from './wire.mjs'
import { spawnHost } from './hosts.js'
import { transportDevice } from './webtransport-device.mjs'

const utf8 = new TextEncoder(), decoder = new TextDecoder('utf-8',{fatal:true})
// Only messages from this boundary may be shown to a visitor.
export class DisplayError extends Error {}
export function createPort({ module, net, gpu, url, font, ca, width, height, frame, status, diagnostics }) {
  const target = new URL(url)
  if (target.protocol !== 'https:' || target.port || target.username || target.password ||
      target.href.length > 8192 || !spawnHost(target.hostname)) throw Error('Unsupported address.')
  const document = {url:target.href, title:'', status:0, direct:true}
  const pending = []
  let queued = 0, closed = false, ack = false, lastFrame = -Infinity
  let wasm, turns = 0, first = true, error, processing = Promise.resolve()
  function enqueue(packet) {
    if (closed) return
    if (queued+packet.length > 32*1024*1024 || pending.length >= 2048) throw Error('Display queue full.')
    pending.push(packet)
    queued += packet.length
  }
  function view(pointer,length) { return new Uint8Array(wasm.memory.buffer,pointer>>>0,length>>>0) }
  const network = streamImports(net,view,status)
  function respond(owner,reply,data) {
    const header = encode(3,owner,JSON.stringify(reply))
    const bytes = data?.length ? encode(3,owner,'',data) : null
    if (bytes && (pending.length >= 2047 || queued+header.length+bytes.length > 32*1024*1024))
      throw Error('Display queue full.')
    enqueue(header)
    if (bytes) enqueue(bytes)
  }
  const graphics = displayGPU(gpu,async (...args)=>respond(...args),status)
  const quic = typeof globalThis.WebTransport === 'function'
    ? transportDevice(globalThis.WebTransport,respond,status) : null
  function output(kind,owner,ptr,size,start,length) {
    if (closed) return
    if (kind===1) {
      if (length !== width*height*4 || length>960*640*4) throw Error('Invalid frame from Blood.')
      if (first) { first=false; status('First frame') }
      lastFrame = performance.now()
      frame(view(start,length).slice().buffer, document)
      return
    }
    if ((size>>>0)>1048576 || (length>>>0)>16777216) throw Error('Oversized device message.')
    const text = decoder.decode(view(ptr,size))
    if (kind===3) {
      if (/^http [1-5]\d\d$/.test(text)) document.status = Number(text.slice(5))
      status(text)
      return
    }
    if (kind===4) { document.url = text || target.href; return }
    if (kind===5) { document.title = text.slice(0,256); return }
    if (kind!==2 || !owner) throw Error('Invalid device message.')
    const command = JSON.parse(text), bytes = view(start,length).slice()
    if (quic && typeof command.op === 'string' && command.op.startsWith('wt:')) {
      quic.dispatch(owner,command,bytes).catch(reason=>{error=reason})
      return
    }
    processing = processing.then(()=>graphics.request(owner,command,bytes)).catch(reason=>{error=reason})
  }
  function exchange(ptr,length) {
    if (closed) return -1
    if (error) throw error
    if (++turns===1) status('Page loop')
    const read = ()=>{
      if (closed) return -1
      if (ack && performance.now()-lastFrame >= 35) { ack=false; enqueue(encode(1)) }
      const dest = view(ptr,length)
      let n = 0
      while (pending.length && n<length) {
        const bytes = pending[0]
        const take = Math.min(length-n,bytes.length)
        dest.set(bytes.subarray(0,take),n)
        if (take === bytes.length) pending.shift()
        else pending[0] = bytes.subarray(take)
        n+=take
        queued-=take
      }
      return n
    }
    if (queued) return read()
    return new Promise(resolve=>setTimeout(resolve,1)).then(read)
  }
  function now(clock) {
    return clock===0 ? BigInt(Date.now())*1000000n : BigInt(Math.floor(performance.now()*1e6))+1n
  }
  const env = {
    ...network.functions,
    berkos_dns: new WebAssembly.Suspending(network.lookup),
    berkos_exchange: new WebAssembly.Suspending(exchange),
    berkos_output: output,
    berkos_random(pointer,length) {
      const out = view(pointer,length)
      for (let i=0;i<out.length;i+=65536) crypto.getRandomValues(out.subarray(i,i+65536))
    },
    clock_gettime(clock,pointer) {
      const ns = now(clock)
      const out = new DataView(wasm.memory.buffer,pointer>>>0,16)
      out.setBigInt64(0,ns/1000000000n,true)
      out.setBigInt64(8,ns%1000000000n,true)
      return 0
    },
    __wasi_clock_time_get(clock,_precision,pointer) {
      new DataView(wasm.memory.buffer,pointer>>>0,8).setBigUint64(0,now(clock),true)
      return 0
    },
  }
  for(const {module:source,name,kind} of WebAssembly.Module.imports(module)){
    if (source!=='env'||kind!=='function'||!Object.hasOwn(env,name)) throw Error('Unapproved port import '+name)
  }
  wasm = new WebAssembly.Instance(module,{env}).exports
  wasm.__wasm_call_ctors?.()
  function copy(bytes) {
    const pointer = wasm.blood_alloc(bytes.byteLength,16)>>>0
    if (!pointer) throw Error('Out of memory.')
    view(pointer,bytes.byteLength).set(bytes)
    return [pointer,bytes.byteLength]
  }
  const driver = utf8.encode(driverSource(gpu,!!quic,diagnostics))
  const args = [...copy(utf8.encode(target.href)),...copy(font),...copy(ca),...copy(driver),width,height]
  return {
    async run() {
      status('Blood wasm32')
      try {
        const result = await WebAssembly.promising(wasm.browser_run)(...args)
        if (!closed) {
          if (result === 10) throw new DisplayError('The live site took too long to respond. Try reloading it.')
          if (result === 6) throw new DisplayError('Blood Browser could not connect to the live site.')
          throw new DisplayError('Blood Browser stopped at page operation '+result+'.')
        }
      } catch (error) {
        if (closed) return
        if (!(error instanceof WebAssembly.RuntimeError)) throw error
        const trap = new DataView(wasm.memory.buffer, wasm.__blood_last_trap_ptr() >>> 0, 16)
        const kind = trap.getUint32(0, true) & 0x7f
        if (kind === 7 || kind === 11 || kind === 13)
          throw new DisplayError('Blood Browser ran out of memory on this page. Try reloading it.')
        throw new DisplayError('Blood Browser stopped while processing the page.' + (kind ? ' Blood trap ' + kind + '.' : ''))
      }
    },
    input(event){
      if (event.type === 'resize') {
        width = event.width
        height = event.height
      }
      enqueue(encode(2,0,JSON.stringify(event)))
    },
    ack(){ ack = true },
    close(){
      if (closed) return
      closed = true
      quic?.close()
      graphics.close()
      network.close()
    },
  }
}
