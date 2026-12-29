import { createPort } from './engine.mjs'
import { spawnNet, spawnTrust } from './net.js'
import { wispBackend, policyBackend } from './transport.mjs'
import { RELAY_PATH } from './hosts.js'

// The supervisor accepts one frame per request. Ack after the previous
// frame has been delivered and the next input is ready.
export function frameSession(start, viewport, frameLimit) {
  const {width,height} = viewport
  const size = width*height*4
  if (!Number.isInteger(width) || !Number.isInteger(height) || width<1 || height<1 ||
      width>960 || height>640 || size>frameLimit) throw Error('Invalid live page size.')
  let pending, failure, port
  function wait() {
    if (failure) throw failure
    if (pending) throw Error('A frame is already pending.')
    return new Promise((resolve,reject)=>{ pending={resolve,reject} })
  }
  function fail(error) {
    if (failure) return
    failure=error
    port?.close()
    pending?.reject(error)
    pending=undefined
  }
  function frame(pixels, document) {
    if (failure) return
    if (!pending || !(pixels instanceof ArrayBuffer) || pixels.byteLength!==size)
      return fail(Error('Unexpected live page frame.'))
    const {resolve} = pending
    pending=undefined
    resolve({...document,width,height,pixels,content:new Uint8Array()})
  }
  port=start(frame)
  const first=wait()
  port.run().then(()=>fail(Error('The live session ended.')),
    ()=>fail(Error('Blood could not finish the live page.')))
  return {
    first,
    input(event) {
      const result=wait()
      try {
        if (event.type!=='tick') port.input(event)
        port.ack()
      } catch(error) { fail(error) }
      return result
    },
    close() { fail(Error('Live page closed.')) },
  }
}

export async function spawnPage(url,viewport,frameLimit,asset) {
  if (!navigator.gpu || !WebAssembly.Suspending || !WebAssembly.promising)
    throw Error('Live Spawn requires WebGPU and WebAssembly JSPI.')
  const [module,font] = await Promise.all([
    WebAssembly.compileStreaming(asset('spawn.wasm')),
    asset('web.ttf').then(r=>r.arrayBuffer()).then(b=>new Uint8Array(b)),
  ])
  if (location.protocol==='https:') {
    const grant=await fetch(RELAY_PATH+'grant',{credentials:'same-origin',redirect:'error',
      cache:'no-store',headers:{'X-Spawn-Relay-Grant':'1'},signal:AbortSignal.timeout(8000)})
    if (!grant.ok) throw Error('Could not start the live game connection.')
  }
  const trust=await spawnTrust()
  const net=spawnNet(wispBackend,{policyBackend})
  try {
    return frameSession(frame=>createPort({module,net,gpu:navigator.gpu,url,font,...trust,
      width:viewport.width,height:viewport.height,frame,status:()=>{}}),viewport,frameLimit)
  } catch (error) { net.close(); throw error }
}
