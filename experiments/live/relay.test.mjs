import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { attachSpawnRelay, GRANT_PATH } from './relay.mjs'
import { CA_PATH, DNS_PATH, RELAY_PATH } from './hosts.js'

const origin = 'https://games.test'
const fetchHeaders = { 'Sec-Fetch-Site': 'same-origin', 'X-Spawn-Relay-Grant': '1' }
const clientHeader = 'cf-connecting-ip'
const client = '203.0.113.10'
const upgrade = {
  Origin: origin,
  Connection: 'Upgrade',
  Upgrade: 'websocket',
  'Sec-WebSocket-Version': '13',
  'Sec-WebSocket-Key': Buffer.from('the sample nonce').toString('base64'), // RFC 6455 §1.3
}

async function fixture(t, { limits, production = true, maxMs, idleMs, trustIp = true } = {}) {
  const peers = new Set()
  const opened = []
  let relay
  const server = createServer((req, res) => {
    if (!relay.handle(req, res)) res.writeHead(404).end()
  })
  server.on('connection', socket => {
    peers.add(socket)
    socket.on('close', () => peers.delete(socket))
  })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const port = server.address().port
  const origins = ['http://127.0.0.1:' + port]
  relay = attachSpawnRelay(server, {
    origins,
    production: production ? { origin, ingressAddress: '127.0.0.1', clientIpHeader: trustIp ? clientHeader : undefined, limits } : undefined,
    maxMs,
    idleMs,
    directBackend() {
      return {
        close() {},
        connect({ host, port }, handlers) {
          const stream = {
            host, port, handlers,
            buffered: 0,
            write(data) { this.buffered += data.length },
            resume() {},
            pause() {},
            end() {},
            destroy() { this.destroyed = true; this.handlers.onClose() },
          }
          opened.push(stream)
          return stream
        },
      }
    },
    policyBackend: backend => backend,
  })
  t.after(() => {
    relay.close()
    for (const socket of peers) socket.destroy()
    server.close()
  })
  function http(path, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = request({
        host: '127.0.0.1', port, path,
        headers: { Host: production ? 'games.test' : '127.0.0.1:' + port, [clientHeader]: client, ...headers },
        signal: AbortSignal.timeout(500),
      }, res => {
        res.resume().once('end', () => resolve({ status: res.statusCode, headers: res.headers }))
      })
      req.once('error', reject)
      req.once('upgrade', (res, socket, head) => {
        socket.on('error', () => socket.destroy())
        socket.resume()
        resolve({ status: res.statusCode, socket, head })
      })
      req.end()
    })
  }
  async function grant(headers) {
    const response = await http(GRANT_PATH, { ...fetchHeaders, ...headers })
    assert.equal(response.status, 204)
    const [setCookie] = response.headers['set-cookie']
    assert.match(setCookie, /; Max-Age=60; Path=\/; Secure; HttpOnly; SameSite=Strict$/)
    return setCookie.split(';')[0]
  }
  return { http, grant, opened, localOrigin: origins[0] }
}

function packet(socket, type, id, body = Buffer.alloc(0)) {
  const message = Buffer.alloc(5 + body.length)
  message[0] = type
  message.writeUInt32LE(id, 1)
  body.copy(message, 5)
  assert.ok(message.length < 126)
  socket.write(Buffer.concat([Buffer.of(130, 128 + message.length, 0, 0, 0, 0), message]))
}

const stream = Buffer.concat([Buffer.of(1, 187, 1), Buffer.from('www.spawn.co')])
const testOptions = { timeout: 2500 }

test('production requires exact Host, Origin and same-origin grant; grant binds the trusted client IP', testOptions, async t => {
  const { http, grant } = await fixture(t)
  assert.equal((await http(GRANT_PATH)).status, 403)
  assert.equal((await http(GRANT_PATH, { ...fetchHeaders, Origin: 'https://other.test' })).status, 403)
  assert.equal((await http(GRANT_PATH, { ...fetchHeaders, Host: 'other.test' })).status, 403)
  assert.equal((await http(GRANT_PATH, { ...fetchHeaders, [clientHeader]: '203.0.113.10, 203.0.113.9' })).status, 403)
  assert.equal((await http(CA_PATH)).status, 403)
  assert.equal((await http(CA_PATH, fetchHeaders)).status, 200)
  assert.equal((await http(DNS_PATH + 'localhost', fetchHeaders)).status, 403)
  assert.equal((await http(RELAY_PATH, upgrade)).status, 403)
  const cookie = await grant()
  assert.equal((await http(RELAY_PATH, { ...upgrade, Origin: 'https://other.test', Cookie: cookie })).status, 403)
  assert.equal((await http(RELAY_PATH, { ...upgrade, [clientHeader]: '203.0.113.11', Cookie: cookie })).status, 403)
  assert.equal((await http(RELAY_PATH, { ...upgrade, Cookie: cookie + '0' })).status, 403)
  const connection = await http(RELAY_PATH, { ...upgrade, [clientHeader]: '::ffff:cb00:710a', Cookie: cookie })
  assert.equal(connection.status, 101)
  connection.socket.destroy()
})

test('without trusted IP configuration, headers cannot evade the shared session or grant budget', testOptions, async t => {
  const { http, grant } = await fixture(t, { trustIp: false, limits: { clientSessions: 1 } })
  const cookie = await grant()
  const connection = await http(RELAY_PATH, { ...upgrade, Cookie: cookie })
  assert.equal(connection.status, 101)
  assert.equal((await http(RELAY_PATH, { ...upgrade, [clientHeader]: '203.0.113.2', Cookie: cookie })).status, 403)
  for (let i = 0; i < 5; i++) await grant()
  assert.equal((await http(GRANT_PATH, { ...fetchHeaders, [clientHeader]: '203.0.113.3' })).status, 429)
})

test('global and per-client stream limits release after closing streams', testOptions, async t => {
  const { http, grant, opened } = await fixture(t, { limits: { clientStreams: 1, globalStreams: 1 } })
  async function connect(ip) {
    const identity = { [clientHeader]: ip }
    const Cookie = await grant(identity)
    const conn = await http(RELAY_PATH, { ...upgrade, ...identity, Cookie })
    assert.equal(conn.status, 101)
    return conn.socket
  }
  const a = await connect(client)
  const b = await connect('203.0.113.11')
  packet(a, 1, 1, stream)
  packet(a, 1, 2, stream)
  await delay(35)
  packet(b, 1, 1, stream)
  await delay(35)
  assert.equal(opened.length, 1)
  packet(a, 4, 1)
  await delay(35)
  packet(b, 1, 2, stream)
  await delay(35)
  assert.equal(opened.length, 2)
  assert.equal(opened[0].destroyed, true)
})

test('client queue limit destroys the entire session and releases its streams', testOptions, async t => {
  const { http, grant, opened } = await fixture(t, { limits: { clientQueuedBytes: 100 } })
  const { socket } = await http(RELAY_PATH, { ...upgrade, Cookie: await grant() })
  const closed = once(socket, 'close')
  packet(socket, 1, 1, stream)
  packet(socket, 1, 2, stream)
  packet(socket, 2, 1, Buffer.alloc(51))
  packet(socket, 2, 2, Buffer.alloc(51))
  await closed
  assert.deepEqual(opened.map(s => [s.buffered, s.destroyed]), [[51, true], [0, true]])
})

test('idle, cumulative byte, and hard lifetime caps close production sessions', testOptions, async t => {
  for (const options of [{ limits: { sessionIdleMs: 40 } }, { limits: { sessionBytes: 45 } }, { maxMs: 80 }]) {
    const { http, grant } = await fixture(t, options)
    const { socket } = await http(RELAY_PATH, { ...upgrade, Cookie: await grant() })
    const closed = once(socket, 'close')
    if (options.limits?.sessionBytes) packet(socket, 1, 1, stream), packet(socket, 2, 1, Buffer.alloc(30))
    await closed
  }
})

test('local development continues without Fetch Metadata, a grant, or a trusted header', testOptions, async t => {
  const { http, localOrigin } = await fixture(t, { production: false })
  assert.equal((await http(CA_PATH)).status, 200)
  assert.equal((await http(GRANT_PATH)).status, 404)
  const { status, socket } = await http(RELAY_PATH, { ...upgrade, Origin: localOrigin })
  assert.equal(status, 101)
  socket.destroy()
})
