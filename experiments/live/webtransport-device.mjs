import { isPublicIPv4 } from './hosts.js'

// HTTP/3 runs in the containing browser. The Blood realm supplies the URL
// and certificate pins. It cannot use another realm's pipes.
export function transportDevice(Native, reply, status = () => {}) {
  const sessions = new Map()
  let stopped = false, active = 0, traffic = 0, serial = 0
  const invalid = () => { throw new DOMException('Invalid channel', 'InvalidStateError') }
  const bytes = n => {
    traffic += n
    if (n > 1048576 || traffic > 192 * 1024 * 1024) throw new DOMException('Transfer limit', 'QuotaExceededError')
  }
  function release(s) {
    clearTimeout(s.connect)
    clearTimeout(s.timer)
    for (const stream of s.channels.values()) {
      stream.reader?.cancel().catch(() => {})
      stream.writer?.abort().catch(() => {})
    }
    s.channels.clear()
    if (sessions.get(s.key) === s) sessions.delete(s.key)
  }
  function shutdown(s, info) {
    try { s.transport.close(info) } finally { release(s) }
  }
  function keep(s, readable, writable) {
    if (sessions.get(s.key) !== s || s.channels.size >= 128) {
      readable?.cancel().catch(() => {})
      writable?.abort().catch(() => {})
      if (sessions.get(s.key) !== s) invalid()
      throw new DOMException('Stream limit','QuotaExceededError')
    }
    const id = ++serial
    s.channels.set(id, {reader:readable?.getReader(),writer:writable?.getWriter()})
    return id
  }
  function done(s, id, channel, field) {
    channel[field]?.releaseLock()
    channel[field] = null
    if (!channel.reader && !channel.writer) s.channels.delete(id)
  }
  async function open(key, args) {
    const [address, options] = args
    if (typeof address !== 'string' || address.length > 4096 || sessions.has(key) || sessions.size >= 8) invalid()
    const url = new URL(address)
    if (url.protocol !== 'https:' || url.port || !isPublicIPv4(url.hostname) || url.username || url.password || url.href.includes('#'))
      throw new DOMException('Unsupported WebTransport URL', 'SecurityError')
    const hashes = options.serverCertificateHashes
    if (!Array.isArray(hashes) || !hashes.length || hashes.length > 8) throw new TypeError('Expected certificate hashes')
    const serverCertificateHashes = hashes.map(({algorithm,value}) => {
      if (algorithm !== 'sha-256' || !Array.isArray(value) || value.length !== 32 ||
          !value.every(n => Number.isInteger(n) && n >= 0 && n < 256)) throw new TypeError('Invalid certificate hash')
      return {algorithm,value:Uint8Array.from(value)}
    })
    const transport = new Native(url.href, {serverCertificateHashes, requireUnreliable:!!options.requireUnreliable,
      congestionControl:options.congestionControl, protocols:options.protocols})
    const s = {key, transport, channels:new Map()}
    sessions.set(key,s)
    s.connect = setTimeout(() => shutdown(s),10000)
    s.timer = setTimeout(() => shutdown(s),15 * 60 * 1000)
    transport.closed.then(() => release(s), () => release(s))
    status('WebTransport connecting')
    try {
      await transport.ready
      clearTimeout(s.connect)
      if (sessions.get(key) !== s) invalid()
      const datagrams = transport.datagrams
      const result = {
        protocol:transport.protocol || '', reliability:transport.reliability || 'pending',
        congestionControl:transport.congestionControl || 'default', maxDatagramSize:datagrams.maxDatagramSize,
        datagrams:keep(s,datagrams.readable,datagrams.writable),
        uni:keep(s,transport.incomingUnidirectionalStreams),
        bidi:keep(s,transport.incomingBidirectionalStreams),
      }
      status('WebTransport ready')
      return result
    } catch(e) { shutdown(s); throw e }
  }
  async function perform(owner, {op,target,id,args=[]}, data) {
    const key = owner + '/' + target
    if (!Number.isSafeInteger(target) || target <= 0 || !Number.isSafeInteger(owner) || owner <= 0) invalid()
    if (op === 'wt:open') return open(key,args)
    const s = sessions.get(key)
    if (!s) invalid()
    const t = s.transport
    if (op === 'wt:closed') return t.closed
    if (op === 'wt:close') { shutdown(s,args[0]); return }
    if (op === 'wt:uni') return keep(s,undefined,await t.createUnidirectionalStream())
    if (op === 'wt:bidi') {
      const stream = await t.createBidirectionalStream()
      return keep(s,stream.readable,stream.writable)
    }
    const ch = s.channels.get(id)
    if (!ch) invalid()
    if (op === 'wt:read' || op === 'wt:accept') {
      if (!ch.reader || ch.busy) invalid()
      ch.busy = true
      try {
        const {done:ended,value} = await ch.reader.read()
        if (ended) { done(s,id,ch,'reader'); return null }
        if (op === 'wt:accept') return keep(s,value.readable ?? value,value.writable)
        if (!(value instanceof Uint8Array)) invalid()
        bytes(value.length)
        return value
      } finally { ch.busy = false }
    }
    if (op === 'wt:cancel') {
      await ch.reader.cancel()
      done(s,id,ch,'reader')
      return
    }
    if (!ch.writer) invalid()
    if (op === 'wt:writerClosed') {
      if (ch.watching) invalid()
      ch.watching = true
      try { await ch.writer.closed; return null }
      catch (error) {
        if (sessions.get(key) !== s || error?.source === 'session') return {source:'session'}
        const code = error?.streamErrorCode
        return {source:'stream', streamErrorCode:Number.isInteger(code) ? code : null}
      } finally {
        if (ch.writer) done(s,id,ch,'writer')
      }
    }
    if (op === 'wt:write') {
      bytes(data.length)
      await ch.writer.write(data)
      return
    }
    if (op === 'wt:abort') await ch.writer.abort()
    else if (op === 'wt:finish') await ch.writer.close()
    else invalid()
    done(s,id,ch,'writer')
  }
  async function dispatch(owner, cmd, data) {
    if (stopped) return
    active++
    try {
      if (active > 384) throw new DOMException('Request limit','QuotaExceededError')
      const value = await perform(owner,cmd,data)
      if (stopped || !cmd.token) return
      if (value instanceof Uint8Array && value.length) reply(owner,{token:cmd.token,bytes:value.length},value)
      else reply(owner,{token:cmd.token,result:value instanceof Uint8Array ? [] : value})
    } catch (e) {
      if (stopped) return
      const error = ['SecurityError','TypeError','InvalidStateError','QuotaExceededError','NetworkError','WebTransportError']
        .includes(e?.name) ? e.name : 'NetworkError'
      if (cmd.op === 'wt:open') status('WebTransport connection failed (' + error + ')')
      if (cmd.token) reply(owner,{token:cmd.token,error})
    } finally { active-- }
  }
  return {
    dispatch,
    close() {
      stopped = true
      for (const s of sessions.values()) shutdown(s)
    },
  }
}
