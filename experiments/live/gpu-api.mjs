// Serialized with the runtime library. Handles are usable in one heap only.
export function commandAPI({ GPUDevice, GPUQueue, refs, request, submit, id }) {
  const GPUBufferUsage = Object.freeze({ MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8,
    INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 })
  const GPUTextureUsage = Object.freeze({ COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4,
    STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 })
  const GPUShaderStage = Object.freeze({ VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 })
  const GPUMapMode = Object.freeze({ READ: 1, WRITE: 2 })
  const canvases = new WeakMap()
  const bytes = (data, start = 0, size) => {
    const unit = data.BYTES_PER_ELEMENT ?? 1
    const length = size === undefined ? data.byteLength - start * unit : size * unit
    return new Uint8Array(data.buffer ?? data, (data.byteOffset ?? 0) + start * unit, length)
  }
  function ref(object) {
    const key = refs.get(object)
    if (!key) throw new TypeError('Invalid GPU resource')
    return key
  }
  function create(object, device, method, args) {
    const key = id()
    refs.set(object, key)
    submit(method, device, key, args)
    object.label = args[0]?.label ?? ''
    return key
  }
  class GPUBuffer {
    constructor(device, desc) {
      this.device = device
      this.size = desc.size
      this.usage = desc.usage
      this.offset = 0
      this.mapState = 'unmapped'
      if (desc.mappedAtCreation) {
        if (desc.size > 16777216) throw RangeError('Map size')
        this.mapping = new ArrayBuffer(desc.size)
        this.mode = GPUMapMode.WRITE
        this.mapState = 'mapped'
      }
      create(this, device, 'createBuffer', [desc])
    }
    async mapAsync(mode, offset = 0, size = this.size - offset) {
      if (this.mapState !== 'unmapped' || size > 16777216 || size <= 0) throw Error('Cannot map buffer')
      this.mapState = 'pending'
      try {
        const result = await request('map', this.device, ref(this), [mode, offset, size, this.readbackFormat, this.alphaMode])
        this.mapping = mode === GPUMapMode.READ ? result : new ArrayBuffer(size)
        this.mode = mode
        this.offset = offset
        this.mapState = 'mapped'
      } catch (e) { this.mapState = 'unmapped'; throw e }
    }
    getMappedRange(offset = 0, size = this.size - offset) {
      const start = offset - this.offset
      if (!this.mapping || start < 0 || start + size > this.mapping.byteLength) throw RangeError('Invalid mapped range')
      if (start === 0 && size === this.mapping.byteLength) return this.mapping
      const portion = this.mapping.slice(start, start + size)
      ;(this.ranges ??= []).push([start, portion])
      return portion
    }
    unmap() {
      if (!this.mapping) return
      const data = this.mode === GPUMapMode.WRITE ? new Uint8Array(this.mapping) : undefined
      if (data) for (const [offset, range] of this.ranges ?? []) data.set(new Uint8Array(range), offset)
      submit('unmap', this.device, ref(this), [this.offset], data)
      this.mapping = this.ranges = undefined
      this.mapState = 'unmapped'
    }
    destroy() { submit('destroy', this.device, ref(this)); this.mapping = this.ranges = undefined; this.mapState = 'unmapped' }
  }
  class GPUTextureView {}
  class GPUTexture {
    constructor(device, desc) {
      this.device = device
      this.width = desc.size.width ?? desc.size[0]
      this.height = desc.size.height ?? desc.size[1] ?? 1
      this.depthOrArrayLayers = desc.size.depthOrArrayLayers ?? desc.size[2] ?? 1
      this.mipLevelCount = desc.mipLevelCount ?? 1
      this.sampleCount = desc.sampleCount ?? 1
      this.dimension = desc.dimension ?? '2d'
      this.format = desc.format
      this.usage = desc.usage
      this.views = []
      create(this, device, 'createTexture', [desc])
    }
    createView(desc = {}) {
      const view = new GPUTextureView()
      this.views.push(create(view, this.device, 'createView', [ref(this), desc]))
      return view
    }
    destroy() {
      for (const key of this.views) submit('destroy', this.device, key)
      this.views.length = 0
      submit('destroy', this.device, ref(this))
    }
  }
  class GPUShaderModule {
    getCompilationInfo() { return request('compilationInfo', this.device, ref(this)) }
  }
  class GPUSampler {}
  class GPUBindGroupLayout {}
  class GPUBindGroup {}
  class GPUPipelineLayout {}
  class GPUQuerySet {
    destroy() { submit('destroy', this.device, ref(this)) }
  }
  class GPURenderPipeline {}
  class GPUComputePipeline {}
  for (const ctor of [GPURenderPipeline, GPUComputePipeline]) {
    Object.assign(ctor.prototype, {
      getBindGroupLayout(index) {
        const layout = new GPUBindGroupLayout()
        create(layout, this.device, 'getBindGroupLayout', [ref(this), index])
        return layout
      }
    })
  }
  // A page may instrument each pass prototype independently. Re-entering a
  // public method on the other prototype can send a wrapper back into itself.
  function recordBindGroup(actions, index, group, offsets = [], start = 0, length = offsets.length - start) {
    if (start < 0 || length < 0 || start + length > offsets.length) throw RangeError('Dynamic offset range')
    actions.push(['group', index, group == null ? null : ref(group), Array.from(offsets).slice(start, start + length)])
  }
  class GPUComputePassEncoder {
    constructor(list) { this.actions = list }
    setPipeline(pipeline) { this.actions.push(['computePipeline',ref(pipeline)]) }
    setBindGroup(index, group, ...rest) { recordBindGroup(this.actions, index, group, ...rest) }
    dispatchWorkgroups(...args) { this.actions.push(['dispatch', ...args]) }
    dispatchWorkgroupsIndirect(buffer, offset) { this.actions.push(['dispatchIndirect',ref(buffer),offset]) }
    end() { this.actions = null }
  }
  class GPURenderPassEncoder {
    constructor(list) { this.actions = list }
    setStencilReference(value) { this.actions.push(['stencil',value]) }
    beginOcclusionQuery(index) { this.actions.push(['beginOcclusion',index]) }
    endOcclusionQuery() { this.actions.push(['endOcclusion']) }
    setBlendConstant(value) { this.actions.push(['blend', snapshot(value)]) }
    setViewport(...args) { this.actions.push(['viewport', ...args]) }
    setScissorRect(...args) { this.actions.push(['scissor', ...args]) }
    executeBundles(bundles) { this.actions.push(['bundles', Array.from(bundles, ref)]) }
    end() { this.actions = null }
  }
  class GPURenderBundle {}
  class GPURenderBundleEncoder {
    constructor(device, desc) {
      this.actions = []
      this.device = device
      this.desc = { ...desc, colorFormats: Array.from(desc.colorFormats) }
    }
    finish(options = {}) {
      const bundle = new GPURenderBundle()
      create(bundle, this.device, 'renderBundle', [this.desc, this.actions, options])
      this.actions = null
      return bundle
    }
  }
  // WebGPU mixes the same draw commands into two independent interfaces.
  // A bundle has no viewport, attachment or pass-ending methods.
  for (const ctor of [GPURenderPassEncoder, GPURenderBundleEncoder]) {
    Object.assign(ctor.prototype, {
      setPipeline(pipeline) { this.actions.push(['pipeline', ref(pipeline)]) },
      setBindGroup(index, group, ...rest) { recordBindGroup(this.actions, index, group, ...rest) },
      setVertexBuffer(slot, buffer, offset = 0, size) { this.actions.push(['vertex', slot, ref(buffer), offset, size]) },
      setIndexBuffer(buffer, format, offset = 0, size) { this.actions.push(['index', ref(buffer), format, offset, size]) },
      draw(...args) { this.actions.push(['draw', ...args]) },
      drawIndexed(...args) { this.actions.push(['drawIndexed', ...args]) },
      drawIndirect(buffer, offset) { this.actions.push(['drawIndirect', ref(buffer), offset]) },
      drawIndexedIndirect(buffer, offset) { this.actions.push(['drawIndexedIndirect', ref(buffer), offset]) },
    })
  }
  // Dictionaries and sequences are consumed when a command is recorded.
  // Renderers reuse the same origin and extent for a whole grid of copies.
  const snapshot = value => value == null ? undefined :
    typeof value[Symbol.iterator] === 'function' ? Array.from(value) : { ...value }
  const texture = t => ({ ...t, texture: ref(t.texture), origin: snapshot(t.origin) })
  const buffer = b => ({ ...b, buffer: ref(b.buffer) })
  const attachment = a => !a ? null : ({ ...a, view: ref(a.view), clearValue: snapshot(a.clearValue),
    resolveTarget: a.resolveTarget ? ref(a.resolveTarget) : undefined })
  class GPUCommandBuffer {
    constructor(actions) { this.actions = actions }
  }
  class GPUCommandEncoder {
    constructor() { this.actions = [] }
    clearBuffer(b, offset = 0, size) { this.actions.push(['clearBuffer', ref(b), offset, size]) }
    resolveQuerySet(query, first, count, target, offset) {
      this.actions.push(['resolveQuerySet', ref(query), first, count, ref(target), offset])
    }
    copyBufferToBuffer(src, off, dst, to, n) {
      this.actions.push(['copyBufferToBuffer', ref(src), off, ref(dst), to, n])
    }
    copyBufferToTexture(src, dst, size) { this.actions.push(['copyBufferToTexture', buffer(src), texture(dst), snapshot(size)]) }
    copyTextureToBuffer(src, dst, size) { this.actions.push(['copyTextureToBuffer', texture(src), buffer(dst), snapshot(size)]) }
    copyTextureToTexture(src, dst, size) { this.actions.push(['copyTextureToTexture', texture(src), texture(dst), snapshot(size)]) }
    beginComputePass(desc = {}) {
      const pass = new GPUComputePassEncoder([])
      this.actions.push(['compute', { label: desc.label, timestampWrites: timestamps(desc.timestampWrites) }, pass.actions])
      return pass
    }
    beginRenderPass(desc) {
      const pass = new GPURenderPassEncoder([])
      this.actions.push(['render', { colorAttachments: Array.from(desc.colorAttachments, attachment),
        occlusionQuerySet: desc.occlusionQuerySet ? ref(desc.occlusionQuerySet) : undefined,
        timestampWrites: timestamps(desc.timestampWrites),
        depthStencilAttachment: attachment(desc.depthStencilAttachment) }, pass.actions])
      return pass
    }
    finish() {
      const command = new GPUCommandBuffer(this.actions)
      this.actions = null
      return command
    }
  }
  const stage = s => ({ ...s, module: ref(s.module) })
  for (const ctor of [GPUCommandEncoder, GPURenderPassEncoder, GPURenderBundleEncoder, GPUComputePassEncoder]) {
    Object.assign(ctor.prototype, {
      pushDebugGroup(label) { this.actions.push(['pushDebugGroup',String(label)]) },
      popDebugGroup() { this.actions.push(['popDebugGroup']) },
      insertDebugMarker(label) { this.actions.push(['insertDebugMarker',String(label)]) },
    })
  }
  const timestamps = writes => writes ? { ...writes, querySet: ref(writes.querySet) } : undefined
  const computeDescriptor = desc => ({ ...desc, layout: desc.layout === 'auto' ? 'auto' : ref(desc.layout),
    compute: stage(desc.compute) })
  const renderDescriptor = desc => ({ ...desc, layout: desc.layout === 'auto' ? 'auto' : ref(desc.layout),
    vertex: stage(desc.vertex), fragment: desc.fragment ? stage(desc.fragment) : undefined })
  function binding({ binding, resource }) {
    if (resource instanceof GPUSampler) return { binding, sampler: ref(resource) }
    if (resource instanceof GPUTextureView) return { binding, view: ref(resource) }
    return { binding, buffer: buffer(resource) }
  }
  function resource(device, object, op, desc) {
    object.device = ref(device)
    create(object, object.device, op, [desc])
    return object
  }
  async function pipelineAsync(device, pipeline, op, desc) {
    const key = id()
    pipeline.device = ref(device)
    await request(op, pipeline.device, key, [desc])
    refs.set(pipeline, key)
    pipeline.label = desc.label ?? ''
    return pipeline
  }
  Object.assign(GPUDevice.prototype, {
    createBuffer(desc) { return new GPUBuffer(ref(this), desc) },
    createTexture(desc) { return new GPUTexture(ref(this), desc) },
    createCommandEncoder() { return new GPUCommandEncoder() },
    createRenderBundleEncoder(desc) { return new GPURenderBundleEncoder(ref(this), desc) },
    createShaderModule(desc) {
      return resource(this, new GPUShaderModule(), 'createShaderModule', { label: desc.label, code: desc.code })
    },
    createSampler(desc = {}) {
      return resource(this, new GPUSampler(), 'createSampler', desc)
    },
    createQuerySet(desc) {
      const queries = resource(this, new GPUQuerySet(), 'createQuerySet', desc)
      queries.type = desc.type
      queries.count = desc.count
      return queries
    },
    createBindGroupLayout(desc) {
      return resource(this, new GPUBindGroupLayout(), 'createBindGroupLayout', { ...desc, entries: Array.from(desc.entries) })
    },
    createPipelineLayout(desc) {
      return resource(this, new GPUPipelineLayout(), 'createPipelineLayout',
        { ...desc, bindGroupLayouts: Array.from(desc.bindGroupLayouts, item => item == null ? null : ref(item)) })
    },
    createBindGroup(desc) {
      return resource(this, new GPUBindGroup(), 'createBindGroup',
        { ...desc, layout: ref(desc.layout), entries: Array.from(desc.entries,binding) })
    },
    createRenderPipeline(desc) {
      return resource(this, new GPURenderPipeline(), 'createRenderPipeline', renderDescriptor(desc))
    },
    async createRenderPipelineAsync(desc) {
      return pipelineAsync(this, new GPURenderPipeline(), 'createRenderPipelineAsync', renderDescriptor(desc))
    },
    createComputePipeline(desc) {
      return resource(this, new GPUComputePipeline(), 'createComputePipeline', computeDescriptor(desc))
    },
    async createComputePipelineAsync(desc) {
      return pipelineAsync(this, new GPUComputePipeline(), 'createComputePipelineAsync', computeDescriptor(desc))
    },
  })
  Object.assign(GPUQueue.prototype, {
    copyExternalImageToTexture(src, dst, size) {
      const w = size.width ?? size[0], h = size.height ?? size[1] ?? 1
      const x = src.origin?.x ?? src.origin?.[0] ?? 0, y = src.origin?.y ?? src.origin?.[1] ?? 0
      if (![x,y,w,h].every(n => Number.isSafeInteger(n) && n >= 0) ||
          (size.depthOrArrayLayers ?? size[2] ?? 1) !== 1 || w * h > 4194304) throw RangeError('Copy extent')
      if (!w || !h) return
      const image = src.source
      if (x+w > (image.videoWidth || image.naturalWidth || image.width) ||
          y+h > (image.videoHeight || image.naturalHeight || image.height)) throw RangeError('Source rect')
      // Use the page's canvas readback so origin-clean checks stay in Blood.
      const surface = new OffscreenCanvas(w,h).getContext('2d')
      if (typeof ImageData === 'function' && image instanceof ImageData) surface.putImageData(image,-x,-y)
      else surface.drawImage(image,x,y,w,h,0,0,w,h)
      const data = surface.getImageData(0,0,w,h).data
      submit('copyImage', ref(this), 0, [texture(dst), [w,h], !!src.flipY], bytes(data))
    },
    writeBuffer(target, offset, data, start = 0, size) {
      submit('writeBuffer', ref(this), ref(target), [offset], bytes(data, start, size))
    },
    writeTexture(dst, data, layout, size) {
      submit('writeTexture', ref(this), 0, [texture(dst), layout, size], bytes(data))
    },
    submit(commands) {
      const device = ref(this)
      const work = Array.from(commands, command => command.actions)
      submit('submit', device, 0, work)
    },
  })
  class GPUCanvasContext {
    constructor(canvas, surface) { this.canvas = canvas; this.surface = surface }
    configure(config) {
      ref(config.device)
      if (!['bgra8unorm', 'rgba8unorm'].includes(config.format)) throw TypeError('Canvas format')
      this.unconfigure()
      this.config = { ...config }
    }
    getConfiguration() { return this.config ? { ...this.config } : null }
    unconfigure() {
      this.current?.destroy()
      this.waiting?.destroy()
      this.config = this.current = this.waiting = undefined
    }
    getCurrentTexture() {
      if (!this.config) throw Error('WebGPU canvas is not configured')
      if (!this.current) {
        const { device, format, usage = GPUTextureUsage.RENDER_ATTACHMENT } = this.config
        const texture = device.createTexture({ format, usage: usage | GPUTextureUsage.COPY_SRC,
          size: [this.canvas.width, this.canvas.height] })
        this.current = texture
        // A page may submit several passes, even to other surfaces, before it
        // finishes the frame. The texture belongs to the turn, not a submit.
        setTimeout(() => {
          if (this.current !== texture) return
          this.current = undefined
          this.waiting?.destroy()
          this.waiting = texture
          if (!this.pending) this.present()
        }, 0)
      }
      return this.current
    }
    async present() {
      const target = this.waiting, config = this.config
      this.waiting = undefined
      this.pending = true
      let staging
      try {
        const { width, height } = target, row = width * 4, pitch = Math.ceil(row / 256) * 256
        staging = config.device.createBuffer({ size: pitch * height, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
        staging.readbackFormat = target.format
        staging.alphaMode = config.alphaMode ?? 'opaque'
        const encoder = config.device.createCommandEncoder()
        encoder.copyTextureToBuffer({ texture: target }, { buffer: staging, bytesPerRow: pitch }, [width, height])
        submit('submit', target.device, 0, [encoder.finish().actions])
        await staging.mapAsync(GPUMapMode.READ)
        if (this.config !== config) return
        const data = new Uint8ClampedArray(staging.getMappedRange())
        const output = this.surface.createImageData(width, height)
        if (pitch === row) output.data.set(data)
        else for (let y = 0; y < height; y++) output.data.set(data.subarray(y * pitch, y * pitch + row), y * row)
        this.surface.putImageData(output, 0, 0)
      } finally {
        staging?.unmap()
        staging?.destroy()
        target.destroy()
        this.pending = false
        if (this.waiting) this.present()
      }
    }
  }
  for (const ctor of [globalThis.HTMLCanvasElement, globalThis.OffscreenCanvas]) {
    if (!ctor) continue
    const get = ctor.prototype.getContext
    ctor.prototype.getContext = function(type, options) {
      if (canvases.has(this)) return type === 'webgpu' ? canvases.get(this) : null
      if (type !== 'webgpu') return get.call(this, type, options)
      const surface = get.call(this, '2d')
      if (!surface) return null
      const context = new GPUCanvasContext(this, surface)
      canvases.set(this, context)
      return context
    }
  }
  Object.assign(globalThis, { GPUBufferUsage, GPUTextureUsage, GPUShaderStage, GPUMapMode,
    GPUBuffer, GPUTexture, GPUTextureView, GPUShaderModule, GPURenderPipeline,
    GPUSampler, GPUBindGroupLayout, GPUBindGroup, GPUPipelineLayout, GPUQuerySet,
    GPUComputePipeline, GPUComputePassEncoder, GPURenderBundle, GPURenderBundleEncoder,
    GPUCommandEncoder, GPURenderPassEncoder, GPUCommandBuffer, GPUCanvasContext })
}
