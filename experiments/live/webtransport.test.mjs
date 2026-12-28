import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
import test from 'node:test'
import { driverSource } from './graphics.mjs'
import { transportDevice } from './webtransport-device.mjs'

const origin = 'https://192.0.2.1'
const policy = {origins:[origin],expiresAt:Date.now()+60000}
const options = {serverCertificateHashes:[{algorithm:'sha-256',value:new Uint8Array(32)}]}
const limit = {timeout:2400}

function channels() {
  let source, sink
  const written = []
  const readable = new ReadableStream({start(c){source=c}})
  const writable = new WritableStream({start(c){sink=c},write(data){written.push([...data])}})
  return {readable,writable,source,sink,written}
}
function fixture(t,{manual=false,permission=policy}={}) {
  const opened = [], inbox = [], timers = new Set()
  const pause = (callback,ms) => {
    const timer = setTimeout(()=>{timers.delete(timer);callback()},ms)
    timers.add(timer)
  }
  class Transport {
    constructor(url,config) {
      opened.push(this)
      this.url = url
      this.config = config
      this.datagrams = {...channels(),maxDatagramSize:1208}
      this.incomingUnidirectionalStreams = new ReadableStream({start:c=>this.incoming=c})
      this.incomingBidirectionalStreams = new ReadableStream({start:c=>this.pairs=c})
      this.ready = new Promise((ok,bad)=>{ this.connect=ok; this.fail=bad })
      this.closed = new Promise((ok,bad)=>{ this.finish=ok; this.lost=bad })
      this.reliability = 'supports-unreliable'
      this.writes = []
      if (!manual) this.connect()
    }
    createUnidirectionalStream() { const pair=channels(); this.writes.push(pair); return Promise.resolve(pair.writable) }
    createBidirectionalStream() { this.bidi = channels(); return Promise.resolve(this.bidi) }
    close(info) { this.fail(Error()); this.finish(info ?? {closeCode:0,reason:''}) }
  }
  const backend = transportDevice(Transport,permission,(owner,reply,data)=>{
    assert.equal(owner,1)
    inbox.push(JSON.stringify(reply))
    if(data)inbox.push(data.slice().buffer)
  })
  const context = {setTimeout:pause,navigator:{},isSecureContext:true,Event,EventTarget,DOMException,
    URL,ReadableStream,WritableStream,ArrayBuffer,Uint8Array,
    __displayRead:()=>inbox.shift(),__displayWrite:(text,bytes)=>{
      const cmd=JSON.parse(text)
      if (!cmd.op.startsWith('wt:')) return true
      const data = bytes === undefined ? new Uint8Array() :
        ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer,bytes.byteOffset,bytes.byteLength).slice() :
        bytes instanceof ArrayBuffer ? new Uint8Array(bytes).slice() : null
      if(!data)return false
      backend.dispatch(1,cmd,data)
      return true
    }}
  t.after(()=>{backend.close();for(const timer of timers)clearTimeout(timer)})
  runInNewContext(driverSource({getPreferredCanvasFormat:()=> 'rgba8unorm'},true), context, {timeout:450})
  return {opened,Socket:context.WebTransport}
}

test('two concurrent transports keep datagrams and both stream directions independent',limit,async t=>{
  const {opened,Socket}=fixture(t)
  const a=new Socket(origin+'/first',options), b=new Socket(origin+'/second',options)
  await Promise.all([a.ready,b.ready])
  assert.equal(a.reliability,'supports-unreliable')
  assert.equal(a.datagrams.maxDatagramSize,1208)
  assert.deepEqual(opened[0].config.serverCertificateHashes,options.serverCertificateHashes)
  const [s0,s1,s2,s3]=await Promise.all([a.createUnidirectionalStream(),a.createUnidirectionalStream(),
    b.createUnidirectionalStream(),b.createUnidirectionalStream()])
  const payload=new Uint8Array([0,7,9,0])
  const read=a.incomingUnidirectionalStreams.getReader().read()
  const stream=channels()
  opened[0].incoming.enqueue(stream.readable)
  const accepted=(await read).value.getReader()
  const waiting=accepted.read()
  await Promise.all([s0,s1,s2,s3].map((s,i)=>s.getWriter().write(payload.subarray(i,i+1))))
  assert.deepEqual(opened.map(s=>s.writes.map(w=>w.written)),[[[[0]],[[7]]],[[[9]],[[0]]]])
  stream.source.enqueue(payload.subarray(1,3))
  assert.deepEqual([...(await waiting).value],[7,9])
  stream.source.close()
  assert.equal((await accepted.read()).done,true)
  const reader=b.datagrams.readable.getReader()
  const writer=b.datagrams.writable.getWriter()
  opened[1].datagrams.source.enqueue(new Uint8Array([44]))
  await writer.write(new DataView(payload.buffer,1,2))
  assert.deepEqual(opened[1].datagrams.written,[[7,9]])
  assert.deepEqual([...(await reader.read()).value],[44])
  const bidi=await a.createBidirectionalStream()
  await bidi.writable.getWriter().write(payload)
  opened[0].bidi.source.enqueue(new Uint8Array([89]))
  assert.deepEqual([...(await bidi.readable.getReader().read()).value],[89])
  const info={closeCode:35,reason:'done'}
  a.close(info)
  assert.deepEqual({...await a.closed},info)
  await writer.write(payload)
  assert.equal(opened[1].datagrams.written.length,2)
  b.close()
  await b.closed
})

test('rejects untrusted URLs, stale DNS or missing certificate pins before dialing',limit,async t=>{
  const {opened,Socket}=fixture(t)
  for(const url of ['http://192.0.2.1/','https://192.0.2.1/#','broken'])
    assert.throws(()=>new Socket(url,options),{name:'SyntaxError'})
  for(const [url,pins] of [[origin,{}],['https://other.test',options],[origin+':444',options],
    ['https://name@192.0.2.1/',options],[origin,{serverCertificateHashes:[{algorithm:'sha-256',value:new Uint8Array(31)}]}]]){
    const s=new Socket(url,pins)
    await assert.rejects(s.ready)
    await assert.rejects(s.closed)
  }
  assert.equal(opened.length,0)
  const stale=fixture(t,{permission:{...policy,expiresAt:Date.now()-1}})
  const session=new stale.Socket(origin,options)
  await assert.rejects(session.ready)
  assert.equal(stale.opened.length,0)
})

test('closing a connecting session releases it and settles both promises',limit,async t=>{
  const {Socket,opened}=fixture(t,{manual:true})
  const session=new Socket(origin,options)
  session.close()
  await assert.rejects(session.ready)
  assert.equal(opened.length,1)
  await assert.rejects(session.closed)
})

test('a stream that finishes opening after shutdown cannot keep a writer lock',limit,async t=>{
  const {opened,Socket}=fixture(t)
  const session=new Socket(origin,options)
  await session.ready
  const native=opened[0], stream=channels()
  native.createUnidirectionalStream=()=>{
    native.finish({closeCode:7,reason:'away'})
    return Promise.resolve(stream.writable)
  }
  await assert.rejects(session.createUnidirectionalStream())
  assert.equal(stream.writable.locked,false)
  assert.equal((await session.closed).closeCode,7)
})

test('an empty datagram does not stall the next pull',limit,async t=>{
  const {opened,Socket}=fixture(t)
  const session=new Socket(origin,options)
  await session.ready
  const reader=session.datagrams.readable.getReader()
  opened[0].datagrams.source.enqueue(new Uint8Array())
  opened[0].datagrams.source.enqueue(new Uint8Array([42]))
  assert.equal((await reader.read()).value.byteLength,0)
  assert.deepEqual([...(await reader.read()).value],[42])
  session.close()
  await session.closed
})
