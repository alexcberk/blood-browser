import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {readGame} from './files.mjs'

export function loadGame(directory){
  return readGame(name=>readFile(join(directory,name)))
}

export async function loopback(files,{prefix='',headers={}}={}){
  const server=createServer((req,res)=>{
    const file=req.url.startsWith(prefix+'/')&&files.get(req.url.slice(prefix.length))
    const {port}=server.address()
    if(!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host)){res.writeHead(403).end();return}
    if(!file||req.method!=='GET'){res.writeHead(404).end();return}
    res.writeHead(200,{'Content-Type':file.type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers})
    res.end(file.body)
  })
  server.requestTimeout=4000
  server.headersTimeout=3000
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  return {url:'http://127.0.0.1:'+server.address().port+prefix+'/',close(){server.close();server.closeAllConnections()}}
}
