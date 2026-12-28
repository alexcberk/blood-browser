// Test-only CDP transport for a narrow set of Dawn operations. No shader text,
// file names, pointers, command strings or URLs are accepted from documents.
import { create, globals } from 'webgpu'
import { limit } from './native.mjs'

function install(format) {
  if(!globalThis.isSecureContext || !globalThis.navigator || navigator.gpu) return
  const send=globalThis.__bloodMetal
  if(typeof send!=='function')return
  let seq=0
  const pending=new Map()
  Object.defineProperty(globalThis,'__bloodComplete',{value:(id,answer)=>{
    const task=pending.get(id)
    if(!task)return
    pending.delete(id)
    clearTimeout(task.timer)
    if(answer.error)task.reject(new Error(answer.error))
    else task.resolve(answer)
  }})
  function request(op, params={}) {
    return new Promise((resolve,reject)=>{
      const id=++seq
      const timer=setTimeout(()=>{pending.delete(id);reject(new Error('GPU response timed out'))},4500)
      pending.set(id,{resolve,reject,timer})
      send(JSON.stringify({id,op,params}))
    })
  }
  class GPUDevice {
    constructor(id,info,limits) {
      this.id=id
      this.adapterInfo=info
      this.limits=limits
      this.features=new Set()
      this.lost=new Promise(resolve=>this.resolveLost=resolve)
      this.queue={onSubmittedWorkDone:()=>request('drain',{device:id}).then(()=>undefined)}
    }
    destroy(){
      if(!this.id)return
      request('destroy',{device:this.id}).catch(()=>{})
      this.resolveLost({reason:'destroyed',message:'Device destroyed'})
      this.id=0
    }
  }
  class GPUAdapter {
    constructor({id,info,limits}) {
      this.id=id
      this.info=Object.freeze(info)
      this.isFallbackAdapter=info.isFallbackAdapter
      this.limits=Object.freeze(limits)
      this.features=new Set()
    }
    async requestDevice(options={}) {
      if(options.requiredFeatures?.length || Object.keys(options.requiredLimits||{}).length)throw new Error('Optional features unavailable')
      const reply=await request('device',{adapter:this.id})
      return new GPUDevice(reply.id,this.info,reply.limits)
    }
    async requestAdapterInfo(){return this.info}
  }
  class GPU {
    getPreferredCanvasFormat(){return format}
    async requestAdapter(options={}) {
      if(options.forceFallbackAdapter)return null
      const answer=await request('adapter',{powerPreference:options.powerPreference})
      return answer.unavailable?null:new GPUAdapter(answer)
    }
  }
  Object.defineProperty(navigator,'gpu',{value:new GPU(),configurable:true})
  Object.assign(globalThis,{GPU,GPUAdapter,GPUDevice})
}

function limitsOf(device){
  const limits={}
  for (const key of ['maxTextureDimension1D','maxTextureDimension2D','maxTextureDimension3D','maxBufferSize','maxBindGroups','maxVertexBuffers','maxStorageBufferBindingSize'])limits[key]=device.limits[key]
  return limits
}

// A reported adapter alone is insufficient evidence of working hardware.
async function verifyQueue(device) {
  const texture=device.createTexture({
    size:[1,1],format:'rgba8unorm',
    usage:globals.GPUTextureUsage.RENDER_ATTACHMENT|globals.GPUTextureUsage.COPY_SRC
  })
  const staging=device.createBuffer({size:256,usage:globals.GPUBufferUsage.MAP_READ|globals.GPUBufferUsage.COPY_DST})
  try {
    const encoder=device.createCommandEncoder()
    const pass=encoder.beginRenderPass({colorAttachments:[{
      view:texture.createView(),clearValue:[0,1,0,1],loadOp:'clear',storeOp:'store'
    }]})
    pass.end()
    encoder.copyTextureToBuffer({texture},{buffer:staging,bytesPerRow:256},[1,1])
    device.queue.submit([encoder.finish()])
    await staging.mapAsync(globals.GPUMapMode.READ)
    const pixel=new Uint8Array(staging.getMappedRange(),0,4)
    if(pixel.join()!=='0,255,0,255')throw Error('Unexpected readback')
    staging.unmap()
  } finally { staging.destroy();texture.destroy() }
}

export async function metal(browser,page) {
  const gpu=create(['backend=metal'])
  const resources=new Map()
  const stats={attached:0,adapters:0,devices:0,submitted:0,denied:0}
  let seq=0,requests=0,closed=false
  const source='('+install.toString()+')('+JSON.stringify(gpu.getPreferredCanvasFormat())+')'
  async function handle(owner,op,params) {
    if(closed||++requests>96)throw Error('Resource limit')
    if(op==='adapter'&&stats.adapters<12){
      const options={}
      if(['high-performance','low-power'].includes(params.powerPreference))options.powerPreference=params.powerPreference
      const adapter=await gpu.requestAdapter(options)
      if(!adapter||closed)return {unavailable:true}
      const {vendor,architecture,device,isFallbackAdapter}=adapter.info
      stats.adapters++
      const id=++seq
      resources.set(id,{owner,adapter})
      console.log('Adapter',vendor,architecture,device,'fallback',isFallbackAdapter)
      return {id,info:{vendor,architecture,device,isFallbackAdapter,description:''},limits:limitsOf(adapter)}
    }
    if(op==='device'&&stats.devices<8){
      const entry=resources.get(params.adapter)
      if(entry?.owner!==owner || !entry.adapter)throw Error('Unknown adapter')
      resources.delete(params.adapter)
      const device=await entry.adapter.requestDevice()
      try { await verifyQueue(device); stats.submitted++ }
      catch(error){device.destroy();throw error}
      if(closed){device.destroy();throw Error('Closed')}
      const id=++seq
      resources.set(id,{owner,device})
      stats.devices++
      return {id,limits:limitsOf(device)}
    }
    const entry=resources.get(params.device)
    if(entry?.owner!==owner||!entry.device)throw Error('Unknown device')
    if(op==='destroy'){
      entry.device.destroy()
      resources.delete(params.device)
      return {}
    }
    if(op==='drain'){
      await entry.device.queue.onSubmittedWorkDone()
      return {}
    }
    throw Error('Operation unavailable')
  }
  async function request(params,sessionId) {
    if(params.name!=='__bloodMetal'||params.payload.length>8192||!sessionId)return
    const {id,op,params:input}=JSON.parse(params.payload)
    if(!Number.isSafeInteger(id)||id<1)return
    const contextId=params.executionContextId
    const owner=sessionId+'-'+contextId
    const reply=await limit(handle(owner,op,input),4000,'Dawn').catch(()=>{
      stats.denied++
      return {error:'Operation unavailable'}
    })
    if(closed)return
    const expression='globalThis.__bloodComplete?.('+id+','+JSON.stringify(reply)+')'
    const result=await browser.send('Runtime.evaluate',{contextId,expression,returnByValue:true},sessionId)
    if(result.exceptionDetails)console.log('GPU reply context unavailable')
  }
  browser.events.on('Runtime.bindingCalled',(params,session)=>request(params,session).catch(()=>{}))
  await page.send('Runtime.addBinding',{name:'__bloodMetal'})
  await page.send('Page.addScriptToEvaluateOnNewDocument',{source})
  async function attach({sessionId,targetInfo,waitingForDebugger}){
    const send=(method,params)=>browser.send(method,params,sessionId)
    try {
      if(targetInfo.type==='worker'){
        stats.attached++
        await send('Runtime.enable')
        await send('Runtime.addBinding',{name:'__bloodMetal'})
        const result=await send('Runtime.evaluate',{expression:source+';typeof navigator.gpu',returnByValue:true})
        console.log('Worker transport',result.result?.value,Boolean(result.exceptionDetails))
      }
    } finally { if(waitingForDebugger)await send('Runtime.runIfWaitingForDebugger') }
  }
  browser.events.on('Target.attachedToTarget',p=>attach(p).catch(e=>console.log('Worker attach',e.message.slice(0,125))))
  await page.send('Target.setAutoAttach',{autoAttach:true,flatten:true,waitForDebuggerOnStart:true,filter:[{type:'worker'}]})
  return {stats,close(){
    closed=true
    for(const {device} of resources.values())device?.destroy()
    resources.clear()
  }}
}
