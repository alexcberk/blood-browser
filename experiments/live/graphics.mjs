import { commandAPI } from './gpu-api.mjs'
import { transportAPI } from './webtransport-api.mjs'

// This function runs in each new Blood JS heap before any site script.
function install(format, commands, transport, diagnostics) {
  const send = globalThis.__displayWrite, read = globalThis.__displayRead
  delete globalThis.__displayWrite
  delete globalThis.__displayRead
  if (typeof send !== 'function' || typeof read !== 'function') return
  // Track lifecycle milestones only. Never send an event, URL, exception
  // text, script or message payload outside the guest.
  const report = JSON.stringify.bind(JSON)
  const sent = new Set()
  const mark = name => {
    if (sent.has(name) || sent.size >= 24) return
    sent.add(name)
    send(report({ op: 'lifecycle', name }))
  }
  function classify(message) {
    if (typeof message !== 'string') return
    const text = message.slice(0, 512).toLowerCase()
    for (const word of ['undefined', 'unsupported', 'not defined', 'not a function', 'constructor', 'failed',
      'invalid', 'timeout', 'audio', 'canvas', 'gpu', 'storage', 'websocket', 'worker', 'network',
      'security', 'iframe', 'postmessage', 'wasm', 'webassembly', 'clone', 'typeerror', 'referenceerror']) {
      if (text.includes(word)) mark(word)
    }
  }
  if (diagnostics && typeof globalThis.addEventListener === 'function') {
    if (typeof globalThis.document === 'object') {
      const kind = location.href === 'about:srcdoc' ? 'srcdoc' : location.protocol === 'about:' ? 'blank' :
        location.protocol === 'https:' ? 'https' : 'other'
      for (const wait of [1200, 8000]) {
        globalThis.setTimeout(() => {
          const count = tag => document.getElementsByTagName(tag).length
          send(report({ op: 'layout', kind, ready: document.readyState, scripts: count('script'),
            frames: count('iframe'), canvases: count('canvas'), elements: count('*') }))
        }, wait)
      }
    } else {
      const scheme = globalThis.location?.protocol
      mark(scheme === 'blob:' ? 'blob worker' : scheme === 'https:' ? 'https worker' :
        scheme === 'data:' ? 'data worker' : 'worker')
      if (typeof globalThis.isSecureContext !== 'boolean') mark('no secure context binding')
    }
    globalThis.addEventListener('error', event => { mark('error'); classify(event.message) })
    globalThis.addEventListener('unhandledrejection', event => {
      mark('rejection')
      if (typeof event.reason === 'string') classify(event.reason)
      else if (event.reason instanceof Error) classify(event.reason.message)
    })
    globalThis.addEventListener('message', () => mark('message'), { once: true })
    globalThis.addEventListener('messageerror', () => mark('messageerror'), { once: true })
    globalThis.addEventListener('load', () => mark('load'), { once: true })
  }
  const secure = !!globalThis.isSecureContext
  if (!secure || !globalThis.navigator || navigator.gpu || !format) {
    send(JSON.stringify({ op: 'capability', secure, hardware: !!format, ready: false }))
    return
  }
  const pending = new Map(), devices = new Map(), refs = new WeakMap()
  const json = JSON.stringify.bind(JSON), parse = JSON.parse.bind(JSON)
  const later = globalThis.setTimeout.bind(globalThis)
  let serial = 0, pollTimer = 0, binary
  function poll() {
    pollTimer = 0
    for (let i = 0; i < 256; i++) {
      const text = read()
      if (text === undefined) break
      if (binary) {
        const { token, bytes } = binary
        binary = undefined
        const task = pending.get(token)
        pending.delete(token)
        if (task) {
          if (text.byteLength === bytes) task.resolve(text)
          else task.reject(new Error('Invalid GPU readback'))
        }
        continue
      }
      const response = parse(text)
      if (response.bytes) { binary = response; continue }
      if (response.uncaptured) {
        const device = devices.get(response.uncaptured)?.device
        if (!device) continue
        const event = new Event('uncapturederror')
        Object.defineProperty(event, 'error', { value: gpuError(response.name) })
        device.dispatchEvent(event)
        device.onuncapturederror?.(event)
        continue
      }
      if (response.lost) {
        devices.get(response.lost)?.resolve({ reason: response.reason, message: 'Device lost' })
        devices.delete(response.lost)
        continue
      }
      const task = pending.get(response.token)
      if (!task) continue
      pending.delete(response.token)
      if (response.error) task.reject(new Error(response.error))
      else task.resolve(response.result)
    }
    for (const [token, task] of pending) {
      if (task.until > Date.now()) continue
      pending.delete(token)
      task.reject(new Error('Browser device timeout'))
    }
    if (pending.size || devices.size) pollTimer = later(poll, pending.size ? 5 : 100)
  }
  function request(op, target, id, args = [], bytes) {
    const token = ++serial
    return new Promise((resolve, reject) => {
      if (!send(json({ op, token, target, id, args }), bytes)) return reject(new Error('Browser device busy'))
      pending.set(token, { resolve, reject, until: Date.now() + (op.startsWith('wt:') ? 910000 : 15000) })
      if (!pollTimer) pollTimer = later(poll, 2)
    })
  }
  function submit(op, target, id, args = [], bytes) {
    if (!send(json({ op, target, id, args }), bytes)) throw new Error('Browser device queue full')
  }
  if (transport) transport({ request, submit, id: () => ++serial })
  function init(object, id, result) {
    refs.set(object, id)
    object.limits = Object.freeze(result.limits)
    object.features = new Set(result.features)
  }
  class GPUQueue {
    constructor(id) { refs.set(this, id) }
    onSubmittedWorkDone() { return request('drain', refs.get(this)) }
  }
  function gpuError(name) {
    const error = new Error('WebGPU operation failed')
    error.name = name || 'GPUValidationError'
    return error
  }
  class GPUDevice extends EventTarget {
    constructor(id, result) {
      super()
      init(this, id, result)
      this.queue = new GPUQueue(id)
      this.adapterInfo = Object.freeze(result.info)
      this.lost = new Promise(resolve => devices.set(id, { resolve, device: this }))
      submit('ready', id)
    }
    pushErrorScope(filter) { submit('pushErrorScope', refs.get(this), 0, [filter]) }
    async popErrorScope() {
      const result = await request('popErrorScope', refs.get(this))
      return result ? gpuError(result.name) : null
    }
    destroy() { request('destroyDevice', refs.get(this)).catch(() => {}) }
  }
  class GPUAdapter {
    constructor(id, result) {
      init(this, id, result)
      this.info = Object.freeze(result.info)
      this.isFallbackAdapter = result.isFallbackAdapter
    }
    async requestAdapterInfo() { return this.info }
    async requestDevice(options = {}) {
      const id = ++serial
      const result = await request('device', refs.get(this), id, [options])
      return new GPUDevice(id, result)
    }
  }
  class GPU {
    getPreferredCanvasFormat() { return format }
    async requestAdapter(options = {}) {
      const id = ++serial
      const result = await request('adapter', 0, id, [options])
      return result.unavailable ? null : new GPUAdapter(id, result)
    }
  }
  Object.defineProperty(navigator, 'gpu', { value: new GPU(), configurable: true })
  Object.assign(globalThis, { GPU, GPUAdapter, GPUDevice, GPUQueue })
  commands({ GPUDevice, GPUQueue, refs, request, submit, id: () => ++serial })
  send(json({ op: 'capability', secure, hardware: !!format, ready: navigator.gpu instanceof GPU }))
}

export function driverSource(gpu, transport = false, diagnostics = false) {
  const format = JSON.stringify(gpu?.getPreferredCanvasFormat() ?? null)
  return '(' + install.toString() + ')(' + format + ',(' + commandAPI.toString() + '),(' + (transport ? transportAPI.toString() : 'null') + '),' + !!diagnostics + ');'
}
