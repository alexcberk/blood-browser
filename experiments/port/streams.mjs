// Restrict the ABI to an outbound, page-local table of 32 TLS streams.
// Blood resolves real public addresses. The relay checks the ClientHello
// against the approved hostname again, then connects to its own DNS result.
const decoder = new TextDecoder('utf-8', { fatal: true })
const HIGH_WATER = 1 << 20, LIMIT = 4 << 20
export function streamImports(net, view, trace) {
  const sockets = new Map(), answers = new Map()
  function close(fd) {
    const s = sockets.get(fd)
    if (!s) return
    sockets.delete(fd)
    s.closed = true
    s.socket.destroy()
  }
  return {
    async lookup(pointer, length) {
      if (length < 1 || length > 253) return 0
      const host = decoder.decode(view(pointer,length))
      try {
        const [address] = await net.lookup(host)
        const octets = address.split('.').map(Number)
        if (octets.length !== 4 || octets.some(n=>!Number.isInteger(n)||n<0||n>255)) return 0
        const ip = octets.reduce((v,n)=>v*256+n,0)
        if (answers.size >= 128 && !answers.has(ip)) return 0
        answers.set(ip,address)
        trace?.('resolved')
        return ip
      } catch { trace?.('DNS failed'); return 0 }
    },
    functions: {
      berkos_open(ip,port) {
        const host = answers.get(ip>>>0)
        if (!host || port !== 443 || sockets.size >= 32) return -1
        let fd = 3
        while (sockets.has(fd)) ++fd
        const s = { queue: [], offset: 0, length: 0, ended: false, error: false, closed: false }
        try {
          s.socket = net.connect({ host, port }, {
            onConnect() {}, onDrain() {},
            onData(data) {
              if (s.closed || !data.length) return
              if (s.length + data.length > LIMIT || s.queue.length >= 4096) {
                s.error = true
                s.socket.destroy()
                return
              }
              s.queue.push(data)
              s.length += data.length
              if (s.length >= HIGH_WATER) s.socket.pause()
            },
            onEnd() { s.ended = true },
            onClose(error) { s.error ||= !!error; s.ended = true },
          })
        } catch { return -1 }
        sockets.set(fd,s)
        return fd
      },
      berkos_close: close,
      berkos_ready(fd) {
        const s = sockets.get(fd)
        return s ? s.length || (s.error || s.ended ? -1 : 0) : 0
      },
      berkos_send(fd,pointer,length) {
        const s = sockets.get(fd)
        if (!s || s.error || s.closed) return -2
        if (s.socket.buffered > HIGH_WATER) return -1
        const n = Math.min(length>>>0, 65536)
        try { s.socket.write(view(pointer,n).slice()); return n }
        catch { return -2 }
      },
      berkos_read(fd,pointer,length) {
        const s = sockets.get(fd)
        if (!s || s.closed) return -2
        if (!s.length) return s.error ? -2 : s.ended ? 0 : -1
        const out = view(pointer,length)
        let n = 0
        const before = s.length
        while (s.queue.length && n < out.length) {
          const chunk = s.queue[0]
          const take = Math.min(out.length-n, chunk.length-s.offset)
          out.set(chunk.subarray(s.offset,s.offset + take),n)
          n += take
          s.length -= take
          s.offset += take
          if (s.offset === chunk.length) { s.queue.shift(); s.offset = 0 }
        }
        if (before >= HIGH_WATER && s.length < HIGH_WATER) s.socket.resume()
        return n
      },
    },
    close() {
      for (const fd of sockets.keys()) close(fd)
      net.close()
    },
  }
}
