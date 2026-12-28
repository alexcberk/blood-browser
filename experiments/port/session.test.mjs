import assert from 'node:assert/strict'
import test from 'node:test'
import {frameSession} from './session.mjs'

function open() {
  const sent=[]
  let emit,close,abort
  const session=frameSession(frame=>{
    emit=frame
    return {
      async run(){return new Promise((resolve,reject)=>{close=resolve;abort=reject})},
      input:event=>sent.push(event),
      close:()=>close(),
      ack:()=>sent.push('ack'),
    }
  },{width:2,height:3},24)
  return {sent,session,emit,abort}
}
test('the renderer requests a fresh frame once per tick or input', {timeout:900}, async()=>{
  const {sent,session,emit}=open()
  const frame=()=>new ArrayBuffer(24)
  emit(frame())
  assert.equal((await session.first).pixels.byteLength,24)
  const next=session.input({type:'tick'})
  assert.throws(()=>session.input({type:'tick'}),/pending/)
  assert.deepEqual(sent,['ack'])
  emit(frame())
  assert.equal((await next).width,2)
  const event={type:'down',x:1,y:2,pressed:true}
  const reply=session.input(event)
  assert.deepEqual(sent,['ack',event,'ack'])
  emit(frame())
  assert.equal((await reply).height,3)
  session.close()
  assert.throws(()=>session.input({type:'tick'}),/closed/)
})
test('oversized renderer output and unexpected termination stop the session',{timeout:900},async()=>{
  assert.throws(()=>frameSession(null,{width:3,height:3},32),/size/)
  const a=open()
  a.emit(new ArrayBuffer(25))
  await assert.rejects(a.session.first,/frame/)
  const b=open()
  b.abort(Error('private network detail'))
  await assert.rejects(b.session.first,/Blood could not finish/)
  assert.throws(()=>b.session.input({type:'tick'}),/Blood could not finish/)
})
