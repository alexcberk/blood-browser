import { createPort, DisplayError } from './engine.mjs'
import { spawnNet, spawnTrust } from './net.js'
import { wispBackend, policyBackend } from './transport.mjs'
import { RELAY_PATH, RELAY_PROTOCOL } from './hosts.js'

const utf8 = new TextEncoder()

// The supervisor accepts one frame per request. Ack after the previous
// frame has been delivered and the next input is ready.
export function frameSession(start, viewport, frameLimit) {
  let width, height, size
  function resize(view) {
    const {width:w, height:h} = view
    if (!Number.isInteger(w) || !Number.isInteger(h) || w<300 || h<180 ||
        w>1152 || h>960 || w*h>403200 || w*h*4>frameLimit)
      throw Error('Invalid live page size.')
    width=w
    height=h
    size=w*h*4
  }
  resize(viewport)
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
    if (document) {
      const address = utf8.encode(document.url).length
      const title = utf8.encode(document.title).length
      if (address>8192 || title>768 || size+address+title>frameLimit)
        return fail(Error('The renderer exceeded its display grant.'))
    }
    const {resolve} = pending
    pending=undefined
    resolve({...document,width,height,pixels,content:new Uint8Array(),hover:true})
  }
  port=start(frame)
  const first=wait()
  port.run().then(()=>fail(Error('The live session ended.')),
    error=>fail(error instanceof DisplayError ? error : Error('Blood could not finish the live page.')))
  function dispatch(event) {
    const {type} = event
    if (type === 'resize') resize(event)
    if (type.startsWith('pointer')) {
      // The current Blood display has one mouse. Ignore additional contacts.
      if (event.primary !== false)
        port.input({...event,type:type.slice(7),pressed:type==='pointerdown'||type==='pointermove'})
    } else if (type === 'key' || type === 'click') {
      if (type === 'key') {
        port.input({...event,type:'keydown'})
        port.input({...event,type:'keyup'})
      } else {
        port.input({...event,type:'down',pressed:true})
        port.input({...event,type:'up',pressed:false})
      }
    } else if (type!=='tick') port.input(event)
  }
  return {
    first,
    input(event) {
      const result=wait()
      try {
        dispatch(event)
        port.ack()
      } catch(error) { fail(error) }
      return result
    },
    close() { fail(Error('Live page closed.')) },
  }
}

async function relayProtocols() {
  const grant = await fetch(RELAY_PATH+'grant',{mode:'same-origin',credentials:'omit',redirect:'error',
    cache:'no-store',headers:{'X-Spawn-Relay-Grant':'2'},signal:AbortSignal.timeout(6500)})
  const ticket = grant.headers.get('X-Spawn-Relay-Ticket')
  if (grant.status !== 204 || !/^[0-9a-f]{64}$/.test(ticket)) throw Error('Live connection unavailable.')
  return [RELAY_PROTOCOL,'grant.'+ticket]
}

export async function spawnPage(url,viewport,frameLimit,asset) {
  if (!navigator.gpu || !WebAssembly.Suspending || !WebAssembly.promising || !globalThis.WebTransport)
    throw Error('Live Spawn needs WebGPU, WebTransport and WebAssembly JSPI. Try a desktop browser with those features.')
  const [module,font] = await Promise.all([
    WebAssembly.compileStreaming(asset('spawn.wasm')),
    asset('web.ttf').then(r=>r.arrayBuffer()).then(b=>new Uint8Array(b)),
  ])
  const trust=await spawnTrust()
  const protocols=location.protocol==='https:' ? relayProtocols : undefined
  const net=spawnNet(wispBackend,{policyBackend,protocols})
  try {
    return frameSession(frame=>createPort({module,net,gpu:navigator.gpu,url,font,...trust,
      width:viewport.width,height:viewport.height,frame,status:()=>{}}),viewport,frameLimit)
  } catch (error) { net.close(); throw error }
}
