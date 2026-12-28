import { spawn } from 'node:child_process'
import { mkdtemp, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once, EventEmitter } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'

import { limit } from './page.mjs'
export { limit, openPage } from './page.mjs'

export async function native(bin) {
  const home = await mkdtemp(join(tmpdir(), 'blood-check-'))
  const env = { PATH:process.env.PATH, HOME:home, TMPDIR:home, CI:'1', XDG_CACHE_HOME:join(home,'cache'), XDG_CONFIG_HOME:join(home,'config') }
  await Promise.all([mkdir(env.XDG_CACHE_HOME), mkdir(env.XDG_CONFIG_HOME)])
  const child = spawn(bin, ['serve','--cdp','--host=127.0.0.1','--port=0','--no-first-page'], {
    stdio:['ignore','pipe','pipe'], env
  })
  const events = new EventEmitter()
  const requests = new Map()
  let socket, seq = 0
  async function close() {
    socket?.close()
    if(child.pid && child.exitCode === null && !child.signalCode) {
      const exited=once(child,'exit')
      child.kill('SIGTERM')
      await Promise.race([exited, delay(1200,undefined,{ref:false})])
      if(child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
    }
    await rm(home,{recursive:true,force:true})
  }
  try {
    const endpoint = await limit(new Promise((resolve,reject)=>{
      let log = ''
      child.once('error',reject)
      child.once('exit',code=>reject(new Error('Browser exited with '+code)))
      for (const stream of [child.stdout,child.stderr]) stream.on('data',chunk=>{
        log=(log+chunk.toString()).slice(-1000)
        const match=log.match(/ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[a-f0-9-]{36}/)
        if(match)resolve(match[0])
      })
    }),5000,'Browser start')
    socket=new WebSocket(endpoint)
    await limit(once(socket,'open'),2500,'CDP open')
  } catch(error) { await close(); throw error }
  socket.onmessage=({data})=>{
    const msg=JSON.parse(data)
    const request=requests.get(msg.id)
    if(request) {
      requests.delete(msg.id)
      if(msg.error)request.reject(new Error(msg.error.message))
      else request.resolve(msg.result)
    } else if(msg.method) events.emit(msg.method,msg.params,msg.sessionId)
  }
  function send(method,params={},sessionId) {
    const id=++seq
    const promise=new Promise((resolve,reject)=>{
      requests.set(id,{resolve,reject})
      socket.send(JSON.stringify({id,method,params,sessionId}))
    })
    return limit(promise,12000,method).finally(()=>requests.delete(id))
  }
  return { send, events, close }
}
