// Runs in each Blood realm. Chrome's network service stays outside the guest.
// Lifecycle reference: Blink modules/webtransport/web_transport.{idl,cc}.
export function transportAPI({ request, submit, id }) {
  const state = new WeakMap()
  const bytes = value => {
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer,value.byteOffset,value.byteLength)
    if (value instanceof ArrayBuffer) return new Uint8Array(value)
    throw new TypeError('Expected a BufferSource')
  }
  class WebTransportError extends DOMException {
    constructor(options = {}) {
      super(String(options.message || 'WebTransport failed'),'WebTransportError')
      this.source = options.source ?? 'stream'
      this.streamErrorCode = options.streamErrorCode ?? null
    }
  }
  const lost = () => new WebTransportError({source:'session'})
  const call = (s,op,channel=0,args=[],data) =>
    request('wt:'+op,s.id,channel,args,data).catch(() => { throw lost() })
  function writable(s,key) {
    let local = false
    return new WritableStream({
      start(controller) {
        // STOP_SENDING can arrive after write() already succeeded.
        const watch = async () => {
          const channel = typeof key === 'number' ? key : await key
          const error = await call(s,'writerClosed',channel)
          if (!local && error) controller.error(new WebTransportError(error))
        }
        watch().catch(() => { if (!local) controller.error(lost()) })
      },
      async write(chunk) {
        // Blood copies the exact byte span in the view's owning realm.
        if (chunk === undefined) throw new TypeError('Expected a BufferSource')
        const channel = typeof key === 'number' ? key : await key
        return call(s,'write',channel,[],chunk)
      },
      async close() { local=true; return call(s,'finish',await key) },
      async abort() { local=true; return call(s,'abort',await key) },
    })
  }
  function readable(s,key,kind) {
    const accept = kind === 'uni' || kind === 'bidi'
    let cancelled = false
    const source = {
      async pull(controller) {
        const channel = typeof key === 'number' ? key : await key
        if (cancelled) return
        let result
        do {
          result = await call(s,accept?'accept':'read',channel)
          if (cancelled) {
            if (accept && result !== null) {
              submit('wt:cancel',s.id,result)
              if (kind === 'bidi') submit('wt:abort',s.id,result)
            }
            return
          }
        } while (!kind && result !== null && !result.byteLength)
        if (result === null) {
          const byob = controller.byobRequest
          controller.close()
          if (byob) byob.respond(0)
        } else if (accept) {
          controller.enqueue(kind === 'uni' ? readable(s,result) : pair(s,result))
        } else {
          const data = new Uint8Array(result)
          controller.enqueue(data)
        }
      },
      async cancel() {
        cancelled = true
        return call(s,'cancel',await key)
      },
    }
    if (!kind) source.type = 'bytes'
    return new ReadableStream(source,{highWaterMark:0})
  }
  function pair(s,key,kind) { return {readable:readable(s,key,kind),writable:writable(s,key)} }
  class WebTransport {
    constructor(address, options = {}) {
      let url
      try { url = new URL(String(address)) } catch { throw new DOMException('Invalid WebTransport URL','SyntaxError') }
      if (url.protocol !== 'https:' || url.href.includes('#'))
        throw new DOMException('WebTransport requires HTTPS without a fragment','SyntaxError')
      const pins = Array.from(options.serverCertificateHashes ?? [],item =>
        ({algorithm:String(item.algorithm),value:Array.from(bytes(item.value))}))
      if (options.allowPooling && pins.length) throw new TypeError('Certificate hashes require a dedicated connection')
      const s = {id:id(), closing:false}
      state.set(this,s)
      s.open = call(s,'open',0,[url.href,{
        serverCertificateHashes:pins,requireUnreliable:!!options.requireUnreliable,
        congestionControl:options.congestionControl,protocols:options.protocols,
      }])
      s.ready = s.open.then(info => {
        if (s.closing) throw lost()
        s.info = info
      })
      s.closed = call(s,'closed').then(info => {
        if (!s.info) throw lost()
        return info
      })
      s.closed.then(() => { s.closing = true },() => { s.closing = true })
    }
    get ready() { return state.get(this).ready }
    get closed() { return state.get(this).closed }
    get reliability() { return state.get(this).info?.reliability ?? 'pending' }
    get congestionControl() { return state.get(this).info?.congestionControl ?? 'default' }
    get protocol() { return state.get(this).info?.protocol ?? '' }
    get datagrams() {
      const s = state.get(this)
      if (!s.datagrams) {
        const key = s.info ? s.info.datagrams : s.open.then(v => v.datagrams)
        s.datagrams = Object.assign(pair(s,key,'datagrams'),{
          incomingMaxAge:null, outgoingMaxAge:null, incomingHighWaterMark:1, outgoingHighWaterMark:1,
        })
        Object.defineProperty(s.datagrams,'maxDatagramSize',{get:()=>s.info?.maxDatagramSize ?? 1024})
      }
      return s.datagrams
    }
    get incomingUnidirectionalStreams() {
      const s = state.get(this)
      return s.uni ??= readable(s,s.info ? s.info.uni : s.open.then(v=>v.uni),'uni')
    }
    get incomingBidirectionalStreams() {
      const s = state.get(this)
      return s.bidi ??= readable(s,s.info ? s.info.bidi : s.open.then(v=>v.bidi),'bidi')
    }
    async createUnidirectionalStream() {
      const s = state.get(this)
      await s.ready
      return writable(s,await call(s,'uni'))
    }
    async createBidirectionalStream() {
      const s = state.get(this)
      await s.ready
      return pair(s,await call(s,'bidi'))
    }
    close(info={}) {
      const s = state.get(this)
      if (s.closing) return
      s.closing = true
      submit('wt:close',s.id,0,[{closeCode:Number(info.closeCode)>>>0,reason:String(info.reason??'')}])
    }
  }
  Object.assign(globalThis,{WebTransport,WebTransportError})
}
