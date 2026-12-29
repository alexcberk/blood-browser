// Only the device belonging to the calling realm can execute these commands.
// Keep resource and command names separate from JavaScript property lookup.
const MAX_BYTES = 128 * 1024 * 1024
export function gpuCommands(device) {
  const objects = new Map()
  let allocated = 0
  function get(id, type) {
    const entry = objects.get(id)
    if (!entry || entry.type !== type) throw TypeError('Invalid resource')
    return entry.object
  }
  function put(id, type, object, bytes = 0) {
    if (!Number.isSafeInteger(id) || id < 1 || objects.size >= 8192 || objects.has(id))
      throw RangeError('Resource limit')
    objects.set(id, { type, object, bytes })
    allocated += bytes
  }
  function capacity(n) {
    if (!Number.isSafeInteger(n) || n < 1 || n + allocated > MAX_BYTES) throw RangeError('Allocation limit')
    return n
  }
  function discard(id) {
    const item = objects.get(id)
    if (!item) return
    if (item.type === 'texture' || item.type === 'buffer' || item.type === 'queries') item.object.destroy()
    allocated -= item.bytes
    objects.delete(id)
  }
  function extent(size) {
    const w = size.width ?? size[0], h = size.height ?? size[1] ?? 1, d = size.depthOrArrayLayers ?? size[2] ?? 1
    if (![w, h, d].every(n => Number.isSafeInteger(n) && n > 0 && n <= 8192)) throw RangeError('Texture dimensions')
    return [w, h, d]
  }
  // Charge the declared format and every mip level. Count depth formats
  // at a minimum of four bytes, since a backend may expand them.
  function textureBytes({ format, sampleCount = 1, mipLevelCount = 1, dimension }, [w, h, d]) {
    if (typeof format !== 'string' || (sampleCount !== 1 && sampleCount !== 4) ||
        !Number.isInteger(mipLevelCount) || mipLevelCount < 1 || mipLevelCount > 14)
      throw RangeError('Texture descriptor')
    const bytes = ['rgba8unorm', 'rgba8unorm-srgb', 'bgra8unorm', 'bgra8unorm-srgb',
      'rg11b10ufloat', 'depth16unorm', 'depth32float', 'depth24plus', 'r8unorm'].includes(format) ? 4 : 16
    let pixels = 0
    for (let i = 0; i < mipLevelCount; i++) {
      pixels += w * h * d
      w = Math.max(1, w >> 1)
      h = Math.max(1, h >> 1)
      if (dimension === '3d') d = Math.max(1, d >> 1)
    }
    return capacity(pixels * bytes * sampleCount)
  }
  function source({ texture, ...options }) { return { ...options, texture: get(texture, 'texture') } }
  function destination({ buffer, ...options }) { return { ...options, buffer: get(buffer, 'buffer') } }
  function attachment(value) {
    if (!value) return null
    const { view, resolveTarget, ...options } = value
    return { ...options, view: get(view, 'view'), resolveTarget: resolveTarget ? get(resolveTarget, 'view') : undefined }
  }
  function debug(encoder, name, label) {
    if (name === 'pushDebugGroup') encoder.pushDebugGroup(label)
    else if (name === 'popDebugGroup') encoder.popDebugGroup()
    else if (name === 'insertDebugMarker') encoder.insertDebugMarker(label)
    else throw TypeError('Unknown GPU command')
  }
  function timestamps(writes) {
    return writes ? { ...writes, querySet: get(writes.querySet, 'queries') } : undefined
  }
  function encodePass(pass, actions) {
    for (const [name, ...args] of actions) {
      switch (name) {
        case 'pipeline': pass.setPipeline(get(args[0], 'pipeline')); break
        case 'computePipeline': pass.setPipeline(get(args[0], 'pipeline')); break
        case 'dispatch': pass.dispatchWorkgroups(...args); break
        case 'dispatchIndirect': pass.dispatchWorkgroupsIndirect(get(args[0], 'buffer'),args[1]); break
        case 'group': pass.setBindGroup(args[0], args[1] == null ? null : get(args[1], 'group'), args[2]); break
        case 'stencil': pass.setStencilReference(args[0]); break
        case 'beginOcclusion': pass.beginOcclusionQuery(args[0]); break
        case 'endOcclusion': pass.endOcclusionQuery(); break
        case 'blend': pass.setBlendConstant(args[0]); break
        case 'vertex': pass.setVertexBuffer(args[0], get(args[1], 'buffer'), args[2], args[3] ?? undefined); break
        case 'index': pass.setIndexBuffer(get(args[0], 'buffer'), args[1], args[2], args[3] ?? undefined); break
        case 'viewport': pass.setViewport(...args); break
        case 'scissor': pass.setScissorRect(...args); break
        case 'draw': pass.draw(...args); break
        case 'drawIndexed': pass.drawIndexed(...args); break
        case 'drawIndirect': pass.drawIndirect(get(args[0], 'buffer'), args[1]); break
        case 'drawIndexedIndirect': pass.drawIndexedIndirect(get(args[0], 'buffer'), args[1]); break
        case 'bundles': pass.executeBundles(args[0].map(key => get(key, 'bundle'))); break
        default: debug(pass,name,args[0])
      }
    }
  }
  function encode(actions) {
    const encoder = device.createCommandEncoder()
    for (const [action, ...p] of actions) {
      switch (action) {
        case 'clearBuffer': encoder.clearBuffer(get(p[0], 'buffer'), p[1], p[2] ?? undefined); break
        case 'resolveQuerySet': encoder.resolveQuerySet(get(p[0], 'queries'), p[1], p[2], get(p[3], 'buffer'), p[4]); break
        case 'copyBufferToBuffer': encoder.copyBufferToBuffer(get(p[0], 'buffer'), p[1], get(p[2], 'buffer'), p[3], p[4]); break
        case 'copyTextureToBuffer': encoder.copyTextureToBuffer(source(p[0]), destination(p[1]), extent(p[2])); break
        case 'copyBufferToTexture': encoder.copyBufferToTexture(destination(p[0]), source(p[1]), extent(p[2])); break
        case 'copyTextureToTexture': encoder.copyTextureToTexture(source(p[0]), source(p[1]), extent(p[2])); break
        case 'compute': {
          const pass = encoder.beginComputePass({ label: p[0].label, timestampWrites: timestamps(p[0].timestampWrites) })
          encodePass(pass, p[1])
          pass.end()
          break
        }
        case 'render': {
          const desc = p[0]
          const pass = encoder.beginRenderPass({
            colorAttachments: desc.colorAttachments.map(attachment),
            occlusionQuerySet: desc.occlusionQuerySet ? get(desc.occlusionQuerySet, 'queries') : undefined,
            timestampWrites: timestamps(desc.timestampWrites),
            depthStencilAttachment: desc.depthStencilAttachment ? attachment(desc.depthStencilAttachment) : undefined
          })
          encodePass(pass, p[1])
          pass.end()
          break
        }
        default: debug(encoder,action,p[0])
      }
    }
    return encoder.finish()
  }
  function stage({ module, ...options }) { return { ...options, module: get(module, 'shader') } }
  function binding({ binding, view, sampler, buffer }) {
    const resource = view != null ? get(view, 'view')
      : sampler != null ? get(sampler, 'sampler') : destination(buffer)
    return { binding, resource }
  }
  return async function execute({ op, id, args: p }, data) {
    switch (op) {
      case 'createBuffer': {
        // Empty vertex and index tables are legal, and still use a handle.
        const size = p[0].size === 0 ? 0 : capacity(p[0].size)
        put(id, 'buffer', device.createBuffer({ ...p[0], size }), size)
        break
      }
      case 'createTexture': {
        const size = extent(p[0].size)
        const cost = textureBytes(p[0], size)
        put(id, 'texture', device.createTexture({ ...p[0], size }), cost)
        break
      }
      case 'createView': put(id, 'view', get(p[0], 'texture').createView(p[1])); break
      case 'createShaderModule': put(id, 'shader', device.createShaderModule(p[0])); break
      case 'compilationInfo': {
        const info = await get(id, 'shader').getCompilationInfo()
        return { messages: Array.from(info.messages, ({ type, message, lineNum, linePos, offset, length }) =>
          ({ type, message, lineNum, linePos, offset, length })) }
      }
      case 'createSampler': put(id, 'sampler', device.createSampler(p[0])); break
      case 'createQuerySet': {
        const cost = capacity(p[0].count * 8)
        put(id, 'queries', device.createQuerySet(p[0]), cost)
        break
      }
      case 'createBindGroupLayout': put(id, 'groupLayout', device.createBindGroupLayout(p[0])); break
      case 'getBindGroupLayout': put(id, 'groupLayout', get(p[0], 'pipeline').getBindGroupLayout(p[1])); break
      case 'createPipelineLayout':
        put(id, 'layout', device.createPipelineLayout({ ...p[0],
          bindGroupLayouts: p[0].bindGroupLayouts.map(key => key == null ? null : get(key, 'groupLayout')) }))
        break
      case 'createBindGroup':
        put(id, 'group', device.createBindGroup({ ...p[0], layout: get(p[0].layout, 'groupLayout'),
          entries: p[0].entries.map(binding) }))
        break
      case 'renderBundle': {
        const encoder = device.createRenderBundleEncoder(p[0])
        encodePass(encoder, p[1])
        put(id, 'bundle', encoder.finish(p[2]))
        break
      }
      case 'createComputePipeline':
      case 'createComputePipelineAsync': {
        const desc = p[0]
        const layout = desc.layout === 'auto' ? 'auto' : get(desc.layout, 'layout')
        const options = { ...desc, layout, compute: stage(desc.compute) }
        put(id, 'pipeline', op === 'createComputePipeline' ? device.createComputePipeline(options)
          : await device.createComputePipelineAsync(options))
        break
      }
      case 'createRenderPipeline':
      case 'createRenderPipelineAsync': {
        const desc = p[0]
        const layout = desc.layout === 'auto' ? 'auto' : get(desc.layout, 'layout')
        const options = { ...desc, layout, vertex: stage(desc.vertex),
          fragment: desc.fragment ? stage(desc.fragment) : undefined }
        put(id, 'pipeline', op === 'createRenderPipeline' ? device.createRenderPipeline(options)
          : await device.createRenderPipelineAsync(options))
        break
      }
      case 'destroy': discard(id); break
      case 'writeBuffer': device.queue.writeBuffer(get(id, 'buffer'), p[0], data); break
      case 'writeTexture': device.queue.writeTexture(source(p[0]), data, p[1], extent(p[2])); break
      case 'copyImage': {
        const target = source(p[0]), size = extent(p[1]), [w,h,d] = size
        if (d !== 1 || data.length !== w*h*4) throw RangeError('Image size')
        const format = target.texture.format
        if (!['rgba8unorm','rgba8unorm-srgb','bgra8unorm','bgra8unorm-srgb'].includes(format))
          throw TypeError('Image texture format')
        const bgra = format.startsWith('bgra')
        const pixels = new Uint8Array(data.length)
        for (let y = 0; y < h; y++) {
          let from = (p[2] ? h-y-1 : y) * w * 4
          let to = y * w * 4
          for (let x = 0; x < w; x++, from += 4, to += 4) {
            const a = target.premultipliedAlpha ? data[from+3]/255 : 1
            pixels[to] = Math.round(data[from+(bgra ? 2 : 0)] * a)
            pixels[to+1] = Math.round(data[from+1] * a)
            pixels[to+2] = Math.round(data[from+(bgra ? 0 : 2)] * a)
            pixels[to+3] = data[from+3]
          }
        }
        device.queue.writeTexture(target, pixels, { bytesPerRow: 4*w }, size)
        break
      }
      case 'submit': device.queue.submit(p.map(encode)); break
      case 'map': {
        const buffer = get(id, 'buffer')
        const [mode, offset, size] = p
        if (!Number.isSafeInteger(size) || size < 0 || size > 16777216) throw RangeError('Map size')
        await buffer.mapAsync(mode, offset, size)
        if (mode === 1) {
          const bytes = new Uint8Array(buffer.getMappedRange(offset, size)).slice()
          if (p[3] === 'bgra8unorm' || p[3] === 'rgba8unorm') {
            const bgra = p[3] === 'bgra8unorm'
            for (let i = 0; i + 3 < bytes.length; i += 4) {
              const alpha = bytes[i + 3]
              const scale = p[4] === 'premultiplied' && alpha ? 255 / alpha : 1
              const b = bytes[i + (bgra ? 0 : 2)]
              bytes[i] = Math.min(255, Math.round(bytes[i + (bgra ? 2 : 0)] * scale))
              bytes[i + 1] = Math.min(255, Math.round(bytes[i + 1] * scale))
              bytes[i + 2] = Math.min(255, Math.round(b * scale))
              if (p[4] === 'opaque') bytes[i + 3] = 255
            }
          }
          return bytes
        }
        break
      }
      case 'unmap': {
        const buffer = get(id, 'buffer')
        if (data.length) new Uint8Array(buffer.getMappedRange(p[0], data.length)).set(data)
        buffer.unmap()
        break
      }
      default: throw TypeError('Unknown GPU operation')
    }
  }
}
