import { gpuCommands } from './commands.mjs'

// The only capabilities received from a page are its own opaque WebGPU handles.
// A display never passes its GPUDevice, DOM or network APIs into the VM.
const limits = [
  'maxTextureDimension1D', 'maxTextureDimension2D', 'maxTextureDimension3D',
  'maxTextureArrayLayers', 'maxBindGroups', 'maxBindGroupsPlusVertexBuffers',
  'maxBindingsPerBindGroup', 'maxDynamicUniformBuffersPerPipelineLayout',
  'maxDynamicStorageBuffersPerPipelineLayout', 'maxSampledTexturesPerShaderStage',
  'maxSamplersPerShaderStage', 'maxStorageBuffersPerShaderStage',
  'maxStorageTexturesPerShaderStage', 'maxUniformBuffersPerShaderStage',
  'maxUniformBufferBindingSize', 'maxStorageBufferBindingSize',
  'minUniformBufferOffsetAlignment', 'minStorageBufferOffsetAlignment',
  'maxVertexBuffers', 'maxBufferSize', 'maxVertexAttributes', 'maxVertexBufferArrayStride',
  'maxInterStageShaderVariables', 'maxColorAttachments', 'maxColorAttachmentBytesPerSample',
  'maxComputeWorkgroupStorageSize', 'maxComputeInvocationsPerWorkgroup',
  'maxComputeWorkgroupSizeX', 'maxComputeWorkgroupSizeY', 'maxComputeWorkgroupSizeZ',
  'maxComputeWorkgroupsPerDimension'
]
const infoFields = ['vendor', 'architecture', 'device', 'description', 'subgroupMinSize',
  'subgroupMaxSize', 'isFallbackAdapter']
function pick(source, keys) {
  return Object.fromEntries(keys.filter(k => source?.[k] !== undefined).map(k => [k, source[k]]))
}

function details(object) {
  return {
    info: pick(object.info ?? object.adapterInfo, infoFields),
    limits: pick(object.limits, limits),
    features: Array.from(object.features),
    isFallbackAdapter: object.isFallbackAdapter ?? object.info?.isFallbackAdapter,
  }
}

export function displayGPU(gpu, reply, log = () => {}) {
  const realms = new Map()
  const observed = new Set()
  let finished = false
  function realm(owner) {
    const objects = new Map()
    const executors = new Map()
    function handle(id, type) {
      const entry = objects.get(id)
      if (!entry || entry.kind !== type) throw TypeError('Invalid GPU handle')
      return entry.value
    }
    function store(id, kind, value) {
      if (!Number.isSafeInteger(id) || id < 1 || objects.has(id) || objects.size >= 16384)
        throw RangeError('GPU handle limit reached')
      objects.set(id, { kind, value })
      return value
    }
    async function perform(cmd, data) {
      const { op, id, target, args = [] } = cmd
      switch (op) {
        case 'adapter': {
          if (!gpu) return { unavailable: true }
          const adapter = await gpu.requestAdapter(pick(args[0], ['powerPreference', 'forceFallbackAdapter', 'featureLevel']))
          if (!adapter) return { unavailable: true }
          return details(store(id, 'adapter', adapter))
        }
        case 'device': {
          if (Array.from(objects.values()).filter(item => item.kind === 'device').length >= 4)
            throw RangeError('Device limit reached')
          const adapter = handle(target, 'adapter')
          const device = await adapter.requestDevice(pick(args[0], ['requiredFeatures', 'requiredLimits', 'label', 'defaultQueue']))
          if (finished) { device.destroy(); return }
          store(id, 'device', device)
          executors.set(id, gpuCommands(device))
          device.addEventListener?.('uncapturederror', event => {
            if (finished) return
            log('GPU validation error')
            reply(owner, { uncaptured: id, name: event.error?.constructor?.name }).catch(() => {})
          })
          device.lost.then(({ reason }) => {
            if (!finished) reply(owner, { lost: id, reason }).catch(() => {})
          })
          return details(device)
        }
        case 'drain': await handle(target, 'device').queue.onSubmittedWorkDone(); break
        case 'pushErrorScope': handle(target, 'device').pushErrorScope(args[0]); break
        case 'popErrorScope': {
          const error = await handle(target, 'device').popErrorScope()
          return error ? { name: error.constructor.name } : null
        }
        case 'destroyDevice':
          handle(target, 'device').destroy()
          executors.delete(target)
          objects.delete(target)
          break
        default:
          if (!executors.has(target)) throw TypeError('Missing GPU device')
          return executors.get(target)(cmd, data)
      }
    }
    return {
      perform,
      close() {
        for (const { kind, value } of objects.values()) if (kind === 'device') value.destroy()
        objects.clear()
        executors.clear()
      }
    }
  }
  return {
    async request(owner, cmd, data) {
      if (finished) return
      if (cmd.op === 'layout') {
        const counts = [cmd.scripts, cmd.frames, cmd.canvases, cmd.elements]
        if (['https', 'blank', 'srcdoc', 'other'].includes(cmd.kind) &&
          ['loading', 'interactive', 'complete'].includes(cmd.ready) && counts.every(Number.isSafeInteger)) {
          log('Realm ' + owner + ' ' + cmd.kind + ' ' + cmd.ready + ' scripts/frames/canvases/elements ' + counts.join('/'))
        }
        return
      }
      if (cmd.op === 'lifecycle') {
        if (['message', 'messageerror', 'load', 'error', 'rejection', 'undefined', 'unsupported', 'not defined', 'not a function',
          'blob worker', 'data worker', 'https worker', 'no secure context binding',
          'constructor', 'failed', 'invalid', 'timeout', 'audio', 'canvas', 'gpu', 'storage', 'websocket',
          'worker', 'network', 'security', 'iframe', 'postmessage', 'wasm', 'webassembly', 'clone', 'typeerror',
          'referenceerror'].includes(cmd.name)) log('Realm ' + owner + ' ' + cmd.name)
        return
      }
      if (cmd.op === 'capability') {
        log('GPU ' + owner + ' · ' + (cmd.secure ? 'secure' : 'insecure') + ' · ' +
          (cmd.hardware ? 'hardware' : 'unavailable') + ' · ' + (cmd.ready ? 'installed' : 'inactive'))
        return
      }
      if (!realms.has(owner)) {
        if (realms.size >= 64) throw RangeError('Too many GPU realms')
        realms.set(owner, realm(owner))
      }
      if (cmd.op === 'ready') { log('GPU ' + owner + ' device ready'); return }
      const op = ['adapter', 'device', 'destroyDevice', 'drain', 'pushErrorScope', 'popErrorScope',
        'createBuffer', 'createTexture', 'createView', 'createShaderModule', 'createRenderPipeline',
        'writeBuffer', 'writeTexture', 'submit', 'map', 'unmap'].includes(cmd.op) ? cmd.op : 'command'
      if (!observed.has(owner + op)) {
        log('GPU ' + owner + ' ' + op)
        observed.add(owner + op)
      }
      try {
        const result = await realms.get(owner).perform(cmd, data)
        if (!cmd.token || finished) return
        if (result instanceof Uint8Array) await reply(owner, { token: cmd.token, bytes: result.length }, result)
        else await reply(owner, { token: cmd.token, result })
      } catch (e) {
        log('GPU ' + op + ' failed (' + e.name + ')')
        if (cmd.token && !finished) await reply(owner, { token: cmd.token, error: e.name })
      }
    },
    close() {
      finished = true
      for (const item of realms.values()) item.close()
      realms.clear()
    }
  }
}
