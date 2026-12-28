// A page owns a single Wasm instance. Only Blood sees HTTP response contents.
// Asyncify yields after each turn, including turns spent waiting for the network.
export function createPage(module, address, font, viewport, frameLimit, exchange = requestHop) {
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const requests = [], replies = []
  let output, pending, action, active = 0, buffered = 0
  const instance = new WebAssembly.Instance(module, {env:{
    berkos_frame, berkos_fetch, berkos_received,
    berkos_random(pointer,length) {
      const bytes = view(pointer,length)
      for (let i=0;i<length;i+=65536) crypto.getRandomValues(bytes.subarray(i,i+65536))
    },
    __wasi_clock_time_get(clock,_precision,pointer) {
      const time = clock === 0 ? BigInt(Date.now())*1000000n : BigInt(Math.floor(performance.now()*1e6))+1n
      new DataView(wasm.memory.buffer,pointer>>>0,8).setBigUint64(0,time,true)
      return 0
    }
  }})
  const wasm = instance.exports
  wasm.__wasm_call_ctors?.()

  function view(pointer,size) {
    return new Uint8Array(wasm.memory.buffer,pointer>>>0,size)
  }
  function read(pointer,size) {
    return decoder.decode(view(pointer,size))
  }
  function berkos_fetch(id, url, size, method, count, accept, length, origin, originSize) {
    if (requests.length + replies.length > 512) throw Error('This page requested too many resources.')
    if (!size || size > 8192 || count > 4 || length > 512 || originSize > 512) {
      replies.push({id,status:403})
      return
    }
    requests.push({id, request:{
      url:read(url,size), method:read(method,count), accept:read(accept,length),
      origin:originSize ? read(origin,originSize) : ''
    }})
    dispatch()
  }
  function dispatch() {
    while (active < 4 && requests.length && buffered < 8*1024*1024) {
      const {id,request} = requests.shift()
      active++
      exchange(request).then(({status,bytes})=>{
        buffered += bytes?.length || 0
        replies.push({id,status,bytes})
      },()=>replies.push({id,status:502})).finally(()=>{ active--; dispatch() })
    }
  }
  function berkos_received(pointer, capacity, meta, words) {
    if (!replies.length) return 0
    const {id,status,bytes} = replies.shift()
    const size = bytes?.length || 0
    if (words !== 2) throw Error('Invalid network interface.')
    // The engine owns the receive buffer. Fail just this resource if it is too large.
    const fits = size <= capacity
    new BigUint64Array(wasm.memory.buffer,meta>>>0,2).set([id,fits ? BigInt(size) : 0n])
    if (size && fits) view(pointer,size).set(bytes)
    buffered -= size
    dispatch()
    return fits ? status : 413
  }

  function allocate(size) {
    const pointer = wasm.blood_alloc(size, 16) >>> 0
    if (!pointer) throw Error('Blood Browser ran out of memory.')
    return pointer
  }
  function copy(bytes) {
    const pointer = allocate(bytes.length)
    view(pointer,bytes.length).set(bytes)
    return pointer
  }
  const url = encoder.encode(address)
  const args = [copy(url), url.length, copy(font), font.length, viewport.width, viewport.height]
  const stackBytes = 256 * 1024
  const stack = allocate(stackBytes)
  new Uint32Array(wasm.memory.buffer,stack,2).set([stack + 8,stack + stackBytes])

  function berkos_frame(pointer, length, width, height, event, words, text, capacity,
                        reading, size, href, hrefSize, title, titleSize, status) {
    if (wasm.asyncify_get_state() === 2) {
      wasm.asyncify_stop_rewind()
      return action
    }
    if (words !== 4 || capacity !== 32) throw Error('Invalid display interface.')
    const label = read(title,Math.min(titleSize,512))
    const loading = Boolean(active || requests.length || replies.length)
    if (hrefSize > 8192) throw Error('The page address is too long.')
    if (!length) {
      if (label) throw Error(label)
      if (hrefSize) output = {newTab:read(href,hrefSize)}
      else output = status === 1 ? {idle:true,loading} : {waiting:true}
    } else {
      const limit = Math.min(size,16384)
      if (width < 300 || width > 1152 || height < 180 || height > 960 ||
          length !== width * height * 4 || width * height > 403200 ||
          length + limit + hrefSize + 512 > frameLimit) throw Error('The renderer exceeded its display grant.')
      const pixels = view(pointer,length).slice().buffer
      const content = view(reading,limit).slice()
      output = {pixels,width,height,content,url:read(href,hrefSize),title:label,status,loading}
    }
    pending = {event:event >>> 0,text:text >>> 0}
    wasm.asyncify_start_unwind(stack)
    return 0
  }

  function run() {
    output = undefined
    let result
    try {
      result = wasm.browser_run(...args)
    } catch (error) {
      if (!(error instanceof WebAssembly.RuntimeError)) throw error
      // Blood's freestanding runtime records the cause before trapping.
      const record = new DataView(wasm.memory.buffer,wasm.__blood_last_trap_ptr() >>> 0,16)
      const kind = record.getUint32(0,true) & 0x7f
      if (kind === 7 || kind === 11 || kind === 13)
        throw Error('Blood Browser ran out of memory on this page. Try reloading it.')
      const detail = kind ? 'Blood trap ' + kind : 'WebAssembly error'
      throw Error('Blood Browser stopped while processing the page (' + detail + ').')
    }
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
      case 'tick': action = 5; break
      default: throw Error('Unknown page event.')
    }
    pending = undefined
    wasm.asyncify_start_rewind(stack)
    return run()
  }
  return {first:run(),input}
}

async function requestHop(request) {
  const response = await fetch('/net/http', {
    method:'POST', credentials:'omit', redirect:'error', referrerPolicy:'origin',
    signal:AbortSignal.timeout(19000), headers:{'Content-Type':'application/json'},
    body:JSON.stringify(request)
  })
  const bytes = response.ok ? new Uint8Array(await response.arrayBuffer()) : undefined
  return {status:response.status,bytes}
}
