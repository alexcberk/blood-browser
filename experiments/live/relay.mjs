// Wisp v1 relay for HTTPS on Spawn's site and game servers.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP, isIPv4 } from 'node:net'
import { performance } from 'node:perf_hooks'
import { rootCertificates } from 'node:tls'
import { spawnHost, isPublicIPv4, RELAY_PATH, RELAY_PROTOCOL, CA_PATH, DNS_PATH } from './hosts.js'

const MAX_MESSAGE = 128 * 1024, HIGH = 1 << 20, MAX_BUFFER = 16 << 20
const CREDIT = 128, MAX_STREAMS = 64, MAX_SESSIONS = 4
const BLOCKED = 0x48, NETWORK_ERROR = 0x03, NORMAL = 0x02
const pem = Buffer.from(rootCertificates.join('\n') + '\n')
const isLoopback = (ip = '') => /^(::ffff:)?127\./.test(ip) || ip === '::1'
export const GRANT_PATH = RELAY_PATH + 'grant'
const GRANT_COOKIE = '__Host-spawn-relay'
const GRANT_MS = 60_000
const TICKET_MS = 15_000
const MiB = 1 << 20
const productionLimits = Object.freeze({
  sessionIdleMs: 120_000,
  sessionBytes: 256 * MiB,
  clientSessions: 4,
  globalSessions: 32,
  clientStreams: 32,
  globalStreams: 128,
  clientQueuedBytes: 16 * MiB,
  globalQueuedBytes: 64 * MiB,
  sessionQueuedBytes: 8 * MiB,
})

function take(global, client, field, amount, globalBurst, clientBurst, intervalMs) {
  const now = performance.now()
  const refill = (owner, burst) => {
    const previous = owner[field]
    const balance = previous
      ? Math.min(burst, previous.balance + (now - previous.at) * burst / intervalMs)
      : burst
    return owner[field] = { balance, at: now }
  }
  const total = refill(global, globalBurst)
  const individual = refill(client, clientBurst)
  if (total.balance < amount || individual.balance < amount) return false
  total.balance -= amount
  individual.balance -= amount
  return true
}

function productionPolicy({ origin, ingressAddress, clientIpHeader, limits = {} }) {
  const permitted = new Set(Array.isArray(origin) ? origin : [origin])
  if (!permitted.size || [...permitted].some(value =>
      typeof value !== 'string' || !value.startsWith('https://') || new URL(value).origin !== value) ||
      !isIP(ingressAddress) || !isLoopback(ingressAddress) ||
      (clientIpHeader !== undefined && !/^[a-z0-9-]+$/.test(clientIpHeader)))
    throw TypeError('Expected an exact HTTPS origin and trusted loopback ingress')
  const configured = { ...productionLimits, ...limits }
  for (const [key, value] of Object.entries(configured))
    if (!Object.hasOwn(productionLimits, key) || !Number.isSafeInteger(value) ||
        value < 1 || value > 0x7fffffff) throw RangeError('Invalid relay limit: ' + key)
  const key = randomBytes(32)
  const tickets = new Map()
  const signature = (origin, client, expires) =>
    createHmac('sha256', key).update(JSON.stringify([origin, client, expires])).digest()
  return {
    origin: req => 'https://' + req.headers.host,
    limits: configured,
    client(req) {
      if (req.socket.remoteAddress !== ingressAddress || !permitted.has(this.origin(req))) return
      if (!clientIpHeader) return 'loopback-ingress'
      const ip = req.headers[clientIpHeader]
      if (typeof ip !== 'string' || ip.includes('%')) return
      if (isIPv4(ip)) return ip
      if (isIP(ip) === 6) {
        const normalized = new URL('http://[' + ip + ']').hostname.slice(1, -1)
        if (!normalized.startsWith('::ffff:')) return normalized
        const [high, low] = normalized.slice(7).split(':').map(group => parseInt(group, 16))
        return [high >> 8, high & 255, low >> 8, low & 255].join('.')
      }
    },
    // Mobile HTTPS and WebSocket requests can arrive from different addresses.
    // Bind the worker's single-use ticket to its HTTPS origin instead.
    ticket(req) {
      const now = performance.now()
      for (const [id, ticket] of tickets) {
        if (ticket.expires > now) break
        tickets.delete(id)
      }
      if (tickets.size >= 256) return
      const id = randomBytes(32).toString('hex')
      tickets.set(id, { origin: this.origin(req), expires: now + TICKET_MS })
      return id
    },
    issue(req, client) {
      const expires = Date.now() + GRANT_MS
      return `${GRANT_COOKIE}=${expires}.${signature(this.origin(req), client, expires).toString('hex')}; Max-Age=60; Path=/; Secure; HttpOnly; SameSite=Strict`
    },
    accepts(req, client) {
      const protocols = req.headers['sec-websocket-protocol']
      if (protocols !== undefined) {
        const offered = protocols.split(',').map(s => s.trim())
        if (offered.length !== 2 || offered[0] !== RELAY_PROTOCOL || !/^grant\.[0-9a-f]{64}$/.test(offered[1])) return false
        const id = offered[1].slice(6)
        const ticket = tickets.get(id)
        if (!ticket || ticket.origin !== this.origin(req)) return false
        tickets.delete(id)
        return ticket.expires > performance.now()
      }
      // Already-open desktops from the previous release still use the cookie.
      const cookies = (req.headers.cookie ?? '').split(';').map(cookie => cookie.trim())
        .filter(cookie => cookie.startsWith(GRANT_COOKIE + '='))
      if (cookies.length !== 1) return false
      const match = /^(\d{13})\.([0-9a-f]{64})$/.exec(cookies[0].slice(GRANT_COOKIE.length + 1))
      if (!match) return false
      const expires = Number(match[1])
      const now = Date.now()
      return expires >= now && expires <= now + GRANT_MS &&
        timingSafeEqual(signature(this.origin(req), client, expires), Buffer.from(match[2], 'hex'))
    },
  }
}

export { isPublicIPv4 }

export async function publicAddresses(name) {
  if (!spawnHost(name) || /[^a-z0-9.-]/.test(name)) throw Error('Unsupported host')
  const addrs = await lookup(name, { family: 4, all: true })
  if (!addrs.length || addrs.some((a) => !isPublicIPv4(a.address)))
    throw Error('Non-public address')
  return addrs.map(({ address }) => address)
}

async function publicAddress(name) {
  return (await publicAddresses(name))[0]
}

/**
 * Add the relay to a loopback http.Server. Other paths are left alone.
 * policyBackend and directBackend are the unkernel SDK's.
 * origins are the exact page origins allowed in local development.
 * Production ingress must preserve the public Host and Origin and strip or
 * overwrite the configured client IP header. Give the relay a dedicated port.
 */
export function attachSpawnRelay(server, { policyBackend, directBackend, origins, maxMs = 30 * 60_000, idleMs = 5 * 60_000, production, log = () => {} }) {
  if (![maxMs, idleMs].every(ms => Number.isSafeInteger(ms) && ms > 0 && ms <= 0x7fffffff))
    throw RangeError('Invalid relay lifetime')
  const policy = production === undefined ? null : productionPolicy(production)
  const limits = policy?.limits
  const sessions = new Set()
  const clients = new Map()
  const total = { streams: 0, queued: 0, pendingDns: 0, helpers: 0 }
  const expireClients = policy && setInterval(() => {
    const cutoff = performance.now() - 120_000
    for (const [id, client] of clients)
      if (!client.sessions && !client.pendingDns && !client.helpers && client.lastSeen < cutoff)
        clients.delete(id)
  }, 30_000).unref()
  let stopped = false

  function identify(req) {
    const id = policy.client(req)
    if (!id) return
    let client = clients.get(id)
    if (!client) {
      if (clients.size >= 2048) return
      client = { id, sessions: 0, streams: 0, queued: 0, pendingDns: 0, helpers: 0 }
      clients.set(id, client)
    }
    client.lastSeen = performance.now()
    return client
  }

  async function checkedAddress(host, client) {
    if (!client) return publicAddress(host)
    if (total.pendingDns >= 32 || client.pendingDns >= 16 ||
        !take(total, client, 'dns', 1, 192, 48, 10_000)) throw Error('DNS limit exceeded')
    total.pendingDns++
    client.pendingDns++
    try {
      return await publicAddress(host)
    } finally {
      total.pendingDns--
      client.pendingDns--
    }
  }

  const allowedRequest = (req) => {
    const bound = server.address()
    return !stopped && isLoopback(bound?.address) && isLoopback(req.socket.remoteAddress) &&
      (policy || ['127.0.0.1', 'localhost'].some((h) => req.headers.host === h + ':' + bound.port))
  }

  function upgrade(req, socket, head) {
    if (req.url !== RELAY_PATH) return
    socket.on('error', () => socket.destroy())
    const key = req.headers['sec-websocket-key']
    const client = policy && allowedRequest(req) && req.headers.origin === policy.origin(req) && identify(req)
    const permitted = policy
      ? client && take(total, client, 'upgrades', 1, 96, 12, 10_000) &&
        policy.accepts(req, client.id) && client.sessions < limits.clientSessions
      : allowedRequest(req) && origins.includes(req.headers.origin)
    if (!permitted || req.method !== 'GET' || req.headers.upgrade?.toLowerCase() !== 'websocket' ||
      !/^[A-Za-z0-9+/]{22}==$/.test(key ?? '') ||
      req.headers['sec-websocket-version'] !== '13' || sessions.size >= (limits?.globalSessions ?? MAX_SESSIONS)) {
      log('refused session')
      socket.setTimeout(1000, () => socket.destroy())
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
    }
    let net
    try {
      net = policyBackend(directBackend(), async ({ host, port, protocol, name }) => {
        const allow = port === 443 && protocol === 'tls' && name === host && spawnHost(name)
        log((allow ? 'allowed ' : 'refused TLS ') + host)
        return allow && { host: await checkedAddress(host, client) }
      }, { timeoutMs: 6500 })
    } catch {
      return socket.destroy()
    }
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    const protocol = policy && req.headers['sec-websocket-protocol'] ? 'Sec-WebSocket-Protocol: ' + RELAY_PROTOCOL + '\r\n' : ''
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' + protocol + 'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    session(socket, head, net, client)
  }

  function session(socket, head, net, client) {
    const streams = new Map()
    let input = Buffer.alloc(0), message = [], messageBytes = 0, closed = false
    let transferred = 0, queued = 0
    const outbound = { queued: 0 }
    const timer = setTimeout(() => socket.destroy(), maxMs)
    const idle = client && setTimeout(close, limits.sessionIdleMs)
    sessions.add(socket)
    if (client) client.sessions++
    socket.setTimeout(0)
    socket.setNoDelay(true)

    function close() {
      if (closed) return
      closed = true
      clearTimeout(timer)
      clearTimeout(idle)
      sessions.delete(socket)
      if (client) {
        client.sessions--
        accountQueue(outbound, 0)
      }
      socket.destroy()
      for (const id of streams.keys()) removeStream(id)?.conn?.destroy()
      net.close()
    }
    socket.on('close', close)
    socket.on('end', close)
    socket.on('drain', () => {
      accountQueue(outbound, socket.writableLength)
      for (const s of streams.values()) s.conn?.resume()
    })

    function allowBytes(bytes) {
      if (!client) return true
      transferred += bytes
      return transferred <= limits.sessionBytes && take(total, client, 'traffic', bytes, 96 * MiB, 24 * MiB, 10_000)
    }

    function accountQueue(item, bytes) {
      if (!client) return true
      if (!Number.isSafeInteger(bytes) || bytes < 0) return false
      const delta = bytes - item.queued
      if (delta > 0 && (queued + delta > limits.sessionQueuedBytes ||
          client.queued + delta > limits.clientQueuedBytes ||
          total.queued + delta > limits.globalQueuedBytes)) return false
      item.queued = bytes
      queued += delta
      client.queued += delta
      total.queued += delta
      return true
    }

    function frame(opcode, body) {
      if (closed) return
      const n = body.length
      const h = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10)
      if (!allowBytes(n + h.length) || !accountQueue(outbound, socket.writableLength + n + h.length)) return close()
      h[0] = 128 | opcode
      if (n < 126) h[1] = n
      else if (n < 65536) { h[1] = 126; h.writeUInt16BE(n, 2) }
      else { h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2) }
      socket.write(Buffer.concat([h, body]), () => {
        if (!closed) accountQueue(outbound, socket.writableLength)
      })
      if (socket.writableLength > HIGH) for (const s of streams.values()) s.conn?.pause()
    }
    function wisp(type, id, body) {
      const h = Buffer.alloc(5)
      h[0] = type
      h.writeUInt32LE(id, 1)
      frame(2, Buffer.concat([h, body]))
    }
    const grant = (id) => { const b = Buffer.alloc(4); b.writeUInt32LE(CREDIT); wisp(3, id, b) }
    function removeStream(id) {
      const stream = streams.get(id)
      if (!stream) return
      clearTimeout(stream.idle)
      streams.delete(id)
      if (client) {
        total.streams--
        client.streams--
        accountQueue(stream, 0)
      }
      return stream
    }

    function closeStream(id, reason, destroy = false) {
      const stream = removeStream(id)
      if (!stream) return
      if (destroy) stream.conn?.destroy()
      wisp(4, id, Buffer.of(reason))
    }

    function open(id, body) {
      const host = body.toString('latin1', 3), port = body.length > 3 ? body.readUInt16LE(1) : 0
      if (!id || streams.has(id)) return close()
      if (client && !take(total, client, 'opens', 1, 256, 48, 10_000)) return close()
      if (body[0] !== 1 || port !== 443 || !spawnHost(host) || streams.size >= MAX_STREAMS ||
          (client && (client.streams >= limits.clientStreams || total.streams >= limits.globalStreams))) {
        log('refused stream')
        return wisp(4, id, Buffer.of(BLOCKED))
      }
      idle?.refresh()
      const s = { received: 0, queued: 0 }
      const refill = () => {
        if (streams.get(id) !== s || !s.conn) return
        if (!accountQueue(s, s.conn.buffered)) return close()
        if (s.received < CREDIT / 2 || s.conn.buffered > HIGH) return
        s.received = 0
        grant(id)
      }
      s.refill = refill
      streams.set(id, s)
      if (client) {
        total.streams++
        client.streams++
      }
      s.idle = setTimeout(() => closeStream(id, 0x47, true), idleMs)
      try {
        s.conn = net.connect({ host, port }, {
          onConnect() { refill() },
          onData(data) {
            if (streams.get(id) !== s) return
            s.idle.refresh()
            idle?.refresh()
            wisp(2, id, data)
          },
          // Wisp has no half-close, so finish the other side too.
          onEnd() { s.conn?.end() },
          onDrain: refill,
          onClose(err) { if (streams.get(id) === s) closeStream(id, err?.code === 'ECONNREFUSED' ? BLOCKED : err ? NETWORK_ERROR : NORMAL) },
        })
        if (streams.get(id) !== s) s.conn.destroy()
      } catch {
        closeStream(id, NETWORK_ERROR, true)
      }
    }

    function packet(m) {
      if (m.length < 5) return close()
      const id = m.readUInt32LE(1), body = m.subarray(5), s = streams.get(id)
      if (m[0] === 1) return open(id, body)
      if (!s) return
      if (m[0] === 2) {
        if (client && (s.received >= CREDIT || !accountQueue(s, s.conn.buffered + body.length))) return close()
        s.idle.refresh()
        if (body.length) idle?.refresh()
        s.received++
        s.conn.write(body)
        if (s.conn.buffered > MAX_BUFFER) return closeStream(id, 0x49, true)
        s.refill()
      } else if (m[0] === 4) {
        removeStream(id).conn.destroy()
      }
    }

    function read(chunk) {
      if (!allowBytes(chunk.length)) return close()
      input = input.length ? Buffer.concat([input, chunk]) : chunk
      while (!closed && input.length >= 2) {
        const fin = input[0] & 128, opcode = input[0] & 15
        let n = input[1] & 127, at = 2
        if (input[0] & 112 || !(input[1] & 128)) return close() // extensions, or unmasked
        if (n === 126) { if (input.length < 4) return; n = input.readUInt16BE(2); at = 4 }
        else if (n === 127) { if (input.length < 10) return; n = Number(input.readBigUInt64BE(2)); at = 10 }
        if (n + messageBytes > MAX_MESSAGE || (opcode >= 8 && (n > 125 || !fin))) return close()
        if (input.length < at + 4 + n) return
        const body = Buffer.from(input.subarray(at + 4, at + 4 + n))
        for (let i = 0; i < n; i++) body[i] ^= input[at + (i & 3)]
        input = input.subarray(at + 4 + n)
        if (opcode === 8) { frame(8, body.subarray(0, 2)); return close() }
        if (opcode === 9) { frame(10, body); continue }
        if (opcode === 10) continue
        if (opcode !== (message.length ? 0 : 2)) return close()
        message.push(body)
        messageBytes += n
        if (!fin) { if (message.length > 64) return close(); continue }
        const whole = message.length === 1 ? body : Buffer.concat(message)
        message = []
        messageBytes = 0
        packet(whole)
      }
    }
    socket.on('data', read)
    grant(0)
    if (head.length) read(head)
  }

  server.on('upgrade', upgrade)
  return {
    /** Serve public addresses and the root certificates on the guest origin. */
    handle(req, res) {
      const dns = req.url.startsWith(DNS_PATH)
      const grant = policy && req.url === GRANT_PATH
      const ticket = grant && req.headers['x-spawn-relay-grant'] === '2'
      if (req.url !== CA_PATH && !dns && !grant) return false
      const { origin } = req.headers
      if (req.method !== 'GET' || !allowedRequest(req) || (policy
        ? ((origin !== undefined && origin !== policy.origin(req)) || req.headers['sec-fetch-site'] !== 'same-origin' ||
          (grant && !ticket && req.headers['x-spawn-relay-grant'] !== '1'))
        : (origin && !origins.includes(origin)))) {
        res.writeHead(403).end()
        return true
      }
      const client = policy && identify(req)
      if (policy && !client) {
        res.writeHead(403).end()
        return true
      }
      if (client) {
        if (total.helpers >= 64 || client.helpers >= 24 ||
            !take(total, client, 'helpers', 1, 192, 48, 10_000) ||
            (grant && !take(total, client, 'grants', 1, 48, 6, 10_000)) ||
            (!grant && !dns && !take(total, client, 'ca', 1, 32, 8, 10_000))) {
          res.writeHead(429, { 'cache-control': 'no-store' }).end()
          return true
        }
        total.helpers++
        client.helpers++
        const finish = () => {
          res.off('finish', finish)
          res.off('close', finish)
          total.helpers--
          client.helpers--
        }
        res.once('finish', finish).once('close', finish)
        res.setTimeout(6500, () => res.destroy())
      }
      if (ticket) {
        const id = policy.ticket(req)
        if (!id) res.writeHead(429, { 'cache-control': 'no-store' }).end()
        else res.writeHead(204, { 'cache-control': 'no-store', 'x-spawn-relay-ticket': id,
          'cross-origin-resource-policy': 'same-origin' }).end()
        return true
      }
      if (grant) {
        res.writeHead(204, { 'cache-control': 'no-store', 'set-cookie': policy.issue(req, client.id),
          'cross-origin-resource-policy': 'same-origin' }).end()
        return true
      }
      if (dns) {
        const host = req.url.slice(DNS_PATH.length)
        if (!spawnHost(host)) res.writeHead(403).end()
        else checkedAddress(host, client).then(ip => {
          if (!res.destroyed) res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store',
            'cross-origin-resource-policy': 'same-origin' }).end(ip)
        }, () => { if (!res.destroyed) res.writeHead(502).end() })
        return true
      }
      res.writeHead(200, { 'content-type': 'application/x-pem-file', 'cache-control': 'no-store', vary: 'Origin',
        'cross-origin-resource-policy': policy ? 'same-origin' : 'same-site',
        ...(!policy && origin && { 'access-control-allow-origin': origin }) }).end(pem)
      return true
    },
    close() {
      stopped = true
      clearInterval(expireClients)
      server.off('upgrade', upgrade)
      for (const s of [...sessions]) s.destroy()
    },
  }
}
