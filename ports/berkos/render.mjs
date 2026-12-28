// A bounded, loopback-only host for the same Blood Browser module as the desktop.
import {createServer} from 'node:http'
import {once} from 'node:events'
import {readFileSync} from 'node:fs'
import {stripVTControlCharacters} from 'node:util'
import {createPage} from './engine.js'
import {transport} from './transport/http.mjs'

const asset = path => readFileSync(new URL('../../' + path, import.meta.url))
const url = new URL(process.argv[2])
if (!['https:','http:'].includes(url.protocol) || url.username || url.password)
  throw Error('Supply a public HTTP or HTTPS address without login details.')
const module = new WebAssembly.Module(asset('out/berkos/browser.wasm'))
const font = asset('tests/corpus/assets/web.ttf')
const server = createServer((req,res)=>{
  if (req.method === 'POST' && req.url === '/net/http') return transport(req,res)
  res.writeHead(404).end()
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const controller = new AbortController()
async function exchange(request) {
  const response = await fetch(origin+'/net/http', {
    method:'POST', redirect:'error', signal:controller.signal,
    headers:{origin,'content-type':'application/json'},
    body:JSON.stringify(request)
  })
  const bytes = response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined
  return {status:response.status, bytes}
}
try {
  const page = createPage(module,url.href,font,{width:720,height:520},25*65536,exchange)
  const until = performance.now()+40000
  let frame, quiet = 0, current = page.first
  while (performance.now() < until) {
    if (current.pixels) frame = current
    if (frame && !current.waiting && !current.loading) quiet++
    else quiet = 0
    if (quiet >= 10) break
    await new Promise(resolve=>setTimeout(resolve,30))
    current = page.input({type:'tick'})
  }
  if (!frame) throw Error('No frame within the page deadline.')
  const report = [frame.status,frame.title,frame.width+'×'+frame.height,frame.pixels.byteLength+' RGBA bytes'].join(' · ')
  const reading = new TextDecoder().decode(frame.content).trim()
  console.log(stripVTControlCharacters(report+'\n'+reading))
} finally {
  controller.abort()
  server.close()
  server.closeAllConnections()
}
