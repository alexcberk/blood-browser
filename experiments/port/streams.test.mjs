import { test } from 'node:test'
import assert from 'node:assert/strict'
import { streamImports } from './streams.mjs'

function pair() {
  const heap = new Uint8Array(2048)
  let events, paused = false, closes = 0, output
  const connection = {
    buffered:0, write(bytes){output=bytes}, destroy(){ ++closes },
    pause(){ paused=true }, resume(){ paused=false },
  }
  const net = {
    async lookup(name){
      if(name!=='allowed.test') throw Error()
      return ['203.0.113.8']
    },
    connect({host,port}, sink) {
      assert.equal(host,'203.0.113.8')
      assert.equal(port,443)
      events = sink
      return connection
    },
    close(){},
  }
  const client = streamImports(net,(p,n)=>heap.subarray(p,p+n))
  const lookup = name=>{
    const bytes = new TextEncoder().encode(name)
    heap.set(bytes)
    return client.lookup(0,bytes.length)
  }
  return {client,heap,lookup,connection,api:client.functions,get events(){return events},
    get paused(){return paused},get closes(){return closes},get output(){return output}}
}

test('only a resolved address on port 443 gets a stream, with a page limit and slot reuse', async()=>{
  const p = pair(), a = p.api
  assert.equal(await p.lookup('denied.test'),0)
  assert.equal(a.berkos_open(0xcb007108,443),-1)
  const ip = await p.lookup('allowed.test')
  assert.equal(ip,0xcb007108)
  assert.equal(a.berkos_open(ip,80),-1)
  for(let i=0;i<32;i++) assert.equal(a.berkos_open(ip|0,443),i+3)
  assert.equal(a.berkos_open(ip,443),-1)
  a.berkos_close(19)
  assert.equal(a.berkos_open(ip,443),19)
  p.client.close()
  assert.equal(p.closes,33)
})

test('fragmented replies preserve order, backpressure and EOF', async()=>{
  const p = pair(), a = p.api
  const fd = a.berkos_open(await p.lookup('allowed.test'),443)
  assert.equal(a.berkos_read(fd,0,3),-1)
  p.events.onData(Uint8Array.of(1,2))
  p.events.onData(Uint8Array.of(3,4,5))
  assert.equal(a.berkos_read(fd,0,3),3)
  assert.equal(a.berkos_ready(fd),2)
  p.events.onEnd()
  assert.equal(a.berkos_read(fd,3,3),2)
  assert.deepEqual([...p.heap.slice(0,5)],[1,2,3,4,5])
  assert.equal(a.berkos_read(fd,0,1),0)
  assert.equal(a.berkos_ready(fd),-1)
  p.client.close()
})

test('socket queues own the bytes supplied by a mutable Wasm heap', async()=>{
  const p = pair(), a = p.api
  const fd=a.berkos_open(await p.lookup('allowed.test'),443)
  p.heap.set([1,2,3])
  assert.equal(a.berkos_send(fd,0,3),3)
  p.heap.fill(0)
  assert.deepEqual([...p.output],[1,2,3])
  p.connection.buffered = 2<<20
  assert.equal(a.berkos_send(fd,0,3),-1)
  p.events.onData(new Uint8Array(1<<20))
  assert.equal(p.paused,true)
  assert.equal(a.berkos_read(fd,0,10),10)
  assert.equal(p.paused,false)
  p.events.onClose(Error('reset'))
  assert.equal(a.berkos_send(fd,0,3),-2)
  p.client.close()
})
