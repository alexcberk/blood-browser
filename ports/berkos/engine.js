// Asyncify saves the Blood entry's continuation between input messages.
export function createPage(module, document, font, viewport, frameLimit) {
  const encoder = new TextEncoder()
  let output, pending, action
  const instance = new WebAssembly.Instance(module, {env:{berkos_frame}})
  const wasm = instance.exports
  wasm.__wasm_call_ctors?.()

  function allocate(size) {
    const pointer = wasm.blood_alloc(size, 16) >>> 0
    if (!pointer) throw Error('Blood Browser ran out of memory.')
    return pointer
  }
  function copy(bytes) {
    const pointer = allocate(bytes.length)
    new Uint8Array(wasm.memory.buffer, pointer, bytes.length).set(bytes)
    return pointer
  }
  const html = encoder.encode(document)
  const args = [copy(html), html.length, copy(font), font.length, viewport.width, viewport.height]
  const stackBytes = 64 * 1024
  const stack = allocate(stackBytes)
  new Uint32Array(wasm.memory.buffer,stack,2).set([stack + 8,stack + stackBytes])

  function berkos_frame(pointer, length, width, height, event, words, text, capacity, reading, size) {
    if (wasm.asyncify_get_state() === 2) {
      wasm.asyncify_stop_rewind()
      return action
    }
    if (width < 300 || width > 720 || height < 180 || height > 560 ||
        length !== width * height * 4 || !(size >= 0 && size <= 16384) || length + size > frameLimit ||
        words !== 4 || capacity !== 32) throw Error('The renderer exceeded its display grant.')
    const pixels = wasm.memory.buffer.slice(pointer >>> 0,(pointer >>> 0) + length)
    if (pixels.byteLength !== length) throw Error('Incomplete display buffer.')
    const content = new Uint8Array(wasm.memory.buffer,reading >>> 0,size).slice()
    output = {pixels,width,height,content}
    pending = {event:event >>> 0,text:text >>> 0}
    wasm.asyncify_start_unwind(stack)
    return 0
  }

  function run() {
    output = undefined
    const result = wasm.browser_run(...args)
    if (wasm.asyncify_get_state() !== 1 || !output)
      throw Error('Blood Browser stopped at page operation ' + result + '.')
    wasm.asyncify_stop_unwind()
    return output
  }

  function input(event) {
    if (!pending) throw Error('No pending frame.')
    const words = new Int32Array(wasm.memory.buffer,pending.event,4)
    switch (event.type) {
      case 'key': {
        action = 1
        const key = encoder.encode(event.key)
        if (!key.length || key.length > 32) throw Error('Invalid key.')
        new Uint8Array(wasm.memory.buffer,pending.text,32).set(key)
        words[0] = key.length
        break
      }
      case 'click':
        action = 2
        words.set([event.x,event.y])
        break
      case 'wheel':
        action = 3
        words.set([event.x,event.y,0,event.dy])
        break
      case 'resize':
        action = 4
        words.set([event.width,event.height])
        break
      default: throw Error('Unknown page event.')
    }
    pending = undefined
    wasm.asyncify_start_rewind(stack)
    return run()
  }
  return {first:run(),input}
}
