import {createServer} from 'node:http'
import {once} from 'node:events'

function capabilities() {
  const rows = []
  for (const version of ['webgl', 'webgl2']) {
    const canvas = typeof document === 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas')
    const gl = canvas.getContext(version)
    if (!gl) { rows.push({version, context:false}); continue }
    const debug = 'WEBGL_debug_renderer_info'
    const details = gl.getExtension(debug)
    const advertised = gl.getSupportedExtensions().includes(debug)
    const renderer = gl.getParameter(gl.RENDERER)
    const diagnostic = gl.getParameter(0x9246)
    const diagnosticError = gl.getError()
    const pixel = new Uint8Array(4)
    gl.clearColor(0,1,0,1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
    rows.push({version,renderer,advertised,debugAccess:!!details,diagnostic,diagnosticError,pixel:[...pixel],drawError:gl.getError()})
  }
  return rows
}

const child = `<!doctype html><title>Child</title>
<style>body { margin:0; background:#14273d; color:white; font:30px system-ui } canvas { display:block } </style>
<canvas width="440" height="220" tabindex="0"></canvas>
<script>
const board = document.querySelector("canvas"), g=board.getContext("2d")
let clicks=0, keys=0, frames=0
function paint() {
  g.fillStyle = clicks ? '#057353' : '#344e83'
  g.fillRect(0,0,440,220)
  g.fillStyle = '#fff'
  g.font = '23px sans-serif'
  g.fillText('Frame and input control',26,48)
  g.fillText('Clicks ' + clicks + '    Keys ' + keys,26,106)
  g.fillRect(22 + frames%360,158,28,28)
  frames++
  if (frames<240) requestAnimationFrame(paint)
}
function notify(kind){ top.postMessage({kind,clicks,keys,frames},'*') }
board.addEventListener('click', () => {board.focus();clicks++;notify('click')})
board.addEventListener('keydown', e => {if(e.key==='a'){keys++;notify('key')}})
paint(); notify('ready')
</script>`
async function localPage(content) {
  const server=createServer((req,res)=>{
    if(req.url!=='/'||req.method!=='GET'){res.writeHead(404).end();return}
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'})
    res.end(content)
  })
  server.requestTimeout=3000
  server.headersTimeout=2000
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  return {origin:'http://127.0.0.1:'+server.address().port,close(){server.closeAllConnections();server.close()}}
}

export async function startFixture(){
  const inner=await localPage(child)
  const outer=await localPage(`<!doctype html><title>Frame control</title>
    <style>body{margin:0;background:#f8f3eb} iframe{display:block;border:0}</style>
    <script>
      window.samples=[]
      window.addEventListener('message', e=>{if(e.origin===${JSON.stringify(inner.origin)})samples.push(e.data)})
      window.mainGL=(${capabilities.toString()})()
      const workerCode = ${JSON.stringify('postMessage(('+capabilities.toString()+')())')}
      const worker=new Worker(URL.createObjectURL(new Blob([workerCode],{type:'text/javascript'})))
      worker.onmessage=e=>window.workerGL=e.data
      worker.onerror=()=>window.workerGL='error'
    </script>
    <iframe width="440" height="220" srcdoc="<style>body{margin:0} iframe{display:block;border:0}</style><iframe width='440' height='220' src='${inner.origin}/'></iframe>"></iframe>`)
  return {url:outer.origin+'/',close(){outer.close();inner.close()}}
}
