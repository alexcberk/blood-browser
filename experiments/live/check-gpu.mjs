import { runInNewContext } from 'node:vm'
import { create } from 'webgpu'
import { driverSource } from './graphics.mjs'
import { displayGPU } from './device.mjs'
import { encode, receive } from './wire.mjs'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
const gpu = create(['backend=metal'])
const source = driverSource(gpu)
const data = new Uint8Array(23147).fill(92)
const packet = encode(2, 1, 'display · 1', data)
const frames = []
await receive([packet.slice(0, 7), packet.slice(7, 17), packet.slice(17), encode(1)],
  (kind, owner, text, bytes) => frames.push([kind, owner, text, bytes]))
assert.deepEqual(frames, [[2, 1, 'display · 1', data], [1, 0, '', new Uint8Array()]])
await assert.rejects(receive([packet.slice(0, -1)], () => {}), /Incomplete/)
console.log('Display handles split UTF-8 and binary packets and rejects incomplete input')
const inbox = [], failures = []
const backend = displayGPU(gpu,async (owner, result, bytes) => {
  assert.equal(owner,1)
  inbox.push(JSON.stringify(result))
  if (bytes?.length) inbox.push(bytes.buffer)
},message => { if (message.includes("failed")) failures.push(message) })
let fifo = Promise.resolve()
const context = {
  navigator:{}, isSecureContext:true, setTimeout, EventTarget, Event,
  OffscreenCanvas: class {
    constructor(width,height) { this.width=width; this.height=height }
    getContext(name) {
      assert.equal(name,'2d')
      return {
        drawImage(image,x,y,w,h) {
          assert.deepEqual([x,y,w,h],[0,0,1,2])
          this.data = image.pixels
        },
        getImageData() { return {data:this.data} },
      }
    }
  },
  HTMLCanvasElement:class {
    width=48
    height=32
    getContext(name) {
      if(name!=='2d')return null
      return {createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),putImageData:img=>this.frame=img.data}
    }
  },
  __displayRead:()=>inbox.shift(),
  __displayWrite:(text, bytes)=>{
    fifo = fifo.then(()=>backend.request(1,JSON.parse(text),bytes?.slice() ?? new Uint8Array()))
    return true
  },
}
try {
  runInNewContext(source,context,{timeout:800})
  assert.equal(context.__displayRead,undefined)
  assert.equal(context.__displayWrite,undefined)
  const adapter=await context.navigator.gpu.requestAdapter()
  assert(adapter.limits.maxTextureDimension2D>0)
  const device = await adapter.requestDevice()
  device.pushErrorScope('validation')
  console.log(adapter.info.architecture,device.limits.maxBufferSize,device.features.size)
  const canvas = new context.HTMLCanvasElement()
  const surface = canvas.getContext('webgpu')
  surface.configure({device,format:context.navigator.gpu.getPreferredCanvasFormat()})
  const module = device.createShaderModule({code:`
    @vertex fn vs(@builtin(vertex_index) i:u32) -> @builtin(position) vec4f {
      let p = array<vec2f,3>(vec2f(-1,-1),vec2f(1,-1),vec2f(0,1));
      return vec4f(p[i],0,1);
    }
    @fragment fn fs() -> @location(0) vec4f { return vec4f(0,1,0,1); }
  `})
  const pipeline=device.createRenderPipeline({layout:'auto',vertex:{module,entryPoint:'vs'},
    fragment:{module,entryPoint:'fs',targets:[{format:context.navigator.gpu.getPreferredCanvasFormat()}]}})
  const enc=device.createCommandEncoder()
  const pass=enc.beginRenderPass({colorAttachments:[{view:surface.getCurrentTexture().createView(),
    clearValue:[1,0,0,1],loadOp:'clear',storeOp:'store'}]})
  pass.setPipeline(pipeline)
  pass.draw(3)
  pass.end()
  device.queue.submit([enc.finish()])
  // A second submit can still use its texture while the first frame is being read back.
  const next = device.createCommandEncoder()
  next.beginRenderPass({colorAttachments:[{view:surface.getCurrentTexture().createView(),
    clearValue:[0,0,1,1],loadOp:'clear',storeOp:'store'}]}).end()
  device.queue.submit([next.finish()])
  await fifo
  assert.deepEqual(failures, [])
  for(let i=0;!canvas.frame && i<150;i++) await delay(10)
  assert.equal(canvas.frame.subarray(0,4).join(),'255,0,0,255')
  const middle=4*(16*48+24)
  assert.equal(canvas.frame.subarray(middle,middle+4).join(),'0,255,0,255')
  console.log('Composited Metal triangle has correct background, foreground and channel order')
  const src=device.createBuffer({size:24,usage:4|8})
  const dest=device.createBuffer({size:24,usage:1|8})
  const input=new Uint32Array([0,1,2,3,4,5])
  device.queue.writeBuffer(src,0,input)
  const copy=device.createCommandEncoder()
  copy.copyBufferToBuffer(src,0,dest,0,24)
  device.queue.submit([copy.finish()])
  await dest.mapAsync(1)
  assert.deepEqual(new Uint32Array(dest.getMappedRange()),input)
  dest.unmap()
  src.destroy()
  dest.destroy()
  console.log('Full buffer round trip passed')
  const storage = device.createBuffer({size:16,usage:context.GPUBufferUsage.STORAGE | context.GPUBufferUsage.UNIFORM})
  const shader = device.createShaderModule({code:`
    @group(0) @binding(0) var<storage,read_write> color: vec4f;
    @compute @workgroup_size(1) fn fill() { color = vec4f(0,0,1,1); }
  `})
  assert.equal((await shader.getCompilationInfo()).messages.length,0)
  const compute = await device.createComputePipelineAsync({layout:'auto',compute:{module:shader,entryPoint:'fill'}})
  const slot = {binding:0,resource:{buffer:storage}}
  const group = device.createBindGroup({layout:compute.getBindGroupLayout(0),entries:[slot]})
  const layout = device.createBindGroupLayout({entries:[
    {binding:0,visibility:context.GPUShaderStage.FRAGMENT,buffer:{type:'uniform'}}]})
  const second = device.createBindGroup({layout,entries:[slot]})
  const paint = device.createShaderModule({code:`
    @group(0) @binding(0) var<uniform> color:vec4f;
    @fragment fn paint() -> @location(0) vec4f { return color; }
  `})
  const format = context.navigator.gpu.getPreferredCanvasFormat()
  const render = await device.createRenderPipelineAsync({
    layout:device.createPipelineLayout({bindGroupLayouts:[layout]}),
    vertex:{module,entryPoint:'vs'},fragment:{module:paint,entryPoint:'paint',targets:[{format}]},
  })
  const bundle = device.createRenderBundleEncoder({colorFormats:[format]})
  bundle.setPipeline(render)
  bundle.setBindGroup(0,second)
  bundle.draw(3)
  const encoder = device.createCommandEncoder()
  const fill = encoder.beginComputePass()
  fill.setPipeline(compute)
  fill.setBindGroup(0,group)
  fill.dispatchWorkgroups(1)
  fill.end()
  canvas.frame = null
  const blue = encoder.beginRenderPass({colorAttachments:[{view:surface.getCurrentTexture().createView(),
    clearValue:[1,0,0,1],loadOp:'clear',storeOp:'store'}]})
  blue.executeBundles([bundle.finish()])
  blue.end()
  device.queue.submit([encoder.finish()])
  for(let i=0;!canvas.frame && i<150;i++) await delay(10)
  assert.equal(canvas.frame.subarray(middle,middle+4).join(),'0,0,255,255')
  storage.destroy()
  console.log('Compute storage reached a bound uniform in a real Metal render bundle')
  const texture = device.createTexture({size:[1,2],format:'bgra8unorm',usage:1|2|4|16})
  const image = {width:1,height:2,pixels:new Uint8ClampedArray([30,60,90,255,60,90,120,85])}
  device.queue.copyExternalImageToTexture({source:image,flipY:true},{texture,premultipliedAlpha:true},[1,2])
  const result = device.createBuffer({size:512,usage:1|8})
  const readback = device.createCommandEncoder()
  readback.copyTextureToBuffer({texture},{buffer:result,bytesPerRow:256},[1,2])
  device.queue.submit([readback.finish()])
  await result.mapAsync(1)
  const rows = new Uint8Array(result.getMappedRange())
  assert.deepEqual([...rows.slice(0,4), ...rows.slice(256,260)],[40,30,20,85,90,60,30,255])
  result.unmap()
  texture.destroy()
  result.destroy()
  console.log('External image upload preserves row orientation, transparency and BGRA channel order')
  assert.equal(await device.popErrorScope(), null)
  await device.queue.onSubmittedWorkDone()
  device.destroy()
  assert.equal((await device.lost).reason,'destroyed')
  const insecure={navigator:{},isSecureContext:false}
  runInNewContext(source,insecure,{timeout:800})
  assert.equal(insecure.navigator.gpu,undefined)
  console.log('Actual Metal device lifecycle and secure-context check passed')
} finally { await fifo; backend.close(); await delay(110) }
