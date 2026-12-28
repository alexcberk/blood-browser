import { wispBackend, policyBackend } from './transport.mjs'
import { spawnNet, spawnTrust } from './net.js'
import { createPort } from './engine.mjs'
import { games } from './catalog.mjs'
const status = diagnostic=>postMessage({diagnostic})
const read = async path=>{
  const r = await fetch(new URL(path,import.meta.url),{credentials:'omit',signal:AbortSignal.timeout(30000)})
  if(!r.ok) throw Error('Missing asset '+path)
  return new Uint8Array(await r.arrayBuffer())
}
let port, started = false
async function boot(id){
  const project = Object.keys(games).indexOf(id)+1
  if (!project || !navigator.gpu || !WebAssembly.Suspending) throw Error('A JSPI and WebGPU browser is required.')
  postMessage({status:'Starting Blood Browser'})
  const [module,font,trust] = await Promise.all([
    read('spawn.wasm').then(bytes=>WebAssembly.compile(bytes)),read('web.ttf'),spawnTrust(),
  ])
  const net = spawnNet(wispBackend,{policyBackend,log:msg=>{if (/^refused DNS [a-z0-9.-]{1,128}$/.test(msg)) status(msg)}})
  port = createPort({module,net,gpu:navigator.gpu,project,font,...trust,width:960,height:600,
    frame:pixels=>postMessage({pixels},[pixels]),status})
  postMessage({status:'Opening Spawn in Blood'})
  await port.run()
}
self.onmessage=({data})=>{
  if (!started && data.id) {
    started=true
    boot(data.id).catch(()=>{
      postMessage({error:'Blood could not open this page.'})
      port?.close()
    })
  } else if (data.ack) port?.ack()
  else if (data.input) port?.input(data.input)
  else if (data.close) port?.close()
}
