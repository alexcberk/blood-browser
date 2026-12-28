import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { connect as tlsConnect, rootCertificates } from 'node:tls'
import { Duplex } from 'node:stream'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawnNet } from './net.js'
import { serve } from './serve.mjs'
import { spawnHost } from './hosts.js'

const [site, vendor, sdk, binary] = process.argv.slice(2)
if (!binary) throw Error('Pass the same four paths as serve.mjs')
const { wispBackend, policyBackend } = await import(pathToFileURL(resolve(vendor, 'web.mjs')))
const relay = await serve({ site, vendor, sdk, binary, seconds: 35, log() {} })
const headers = { Origin: relay.origin }
const net = spawnNet(wispBackend, { policyBackend, origin: relay.origin, headers })
const raw = wispBackend(relay.origin.replace('http', 'ws') + '/spawn-relay/', { headers })
test.after(() => { net.close(); raw.close(); relay.stop() })

function pipe(backend, host, port = 443) {
  let conn
  const d = new Duplex({ read() {}, write(b, _, done) { conn.write(new Uint8Array(b)); done() }, final(done) { conn.end(); done() }, destroy(e, done) { conn.destroy(); done(e) } })
  conn = backend.connect({ host, port }, { onConnect() {}, onDrain() {}, onEnd() { d.push(null) }, onData: (b) => d.push(Buffer.from(b)), onClose: (e) => e ? d.destroy(e) : d.push(null) })
  return d
}
function hello(backend, host, servername = host, port = 443) {
  return new Promise((resolve, reject) => {
    const s = tlsConnect({ socket: pipe(backend, host, port), servername, ca: rootCertificates }, () => { resolve(s.authorized); s.destroy() })
    s.setTimeout(9000, () => s.destroy(Error('timeout')))
    s.on('error', reject)
  })
}
for (const host of ['www.spawn.co', 'spawn.co', 'spawnfile.io', 'wall.spawn.co', 'play.spawn.co'])
  test('verified TLS ' + host, async () => {
    const [ip] = await net.lookup(host)
    assert.doesNotMatch(ip,/^198\.(18|19)\./)
    assert.equal(await hello(net, ip, host), true)
  })
test('the versioned website loads the same browser app and guest modules', async () => {
  for (const path of ['/apps/browser.js', '/live/mount.mjs', '/desktop.js']) {
    const read = async name => {
      const response = await fetch(relay.origin + name, {signal: AbortSignal.timeout(3000)})
      assert.equal(response.status, 200)
      return response.text()
    }
    assert.equal(await read('/v2' + path), await read(path))
  }
})
test('off-list names do not resolve', async () => {
  assert.equal(spawnHost('2.us-east-1-atl-2a.hosts.hosts.spawn.world'), true)
  for (const name of ['localhost','127.0.0.1','unrelated.test','evil.2.us-east-1-atl-2a.hosts.hosts.spawn.world',
                       '2.us-east-1-atl-2a.hosts.hosts.spawn.world.evil.test']) {
    assert.equal(spawnHost(name),false)
    const r = await fetch(relay.origin+'/spawn-dns/'+name,{signal:AbortSignal.timeout(3000)})
    assert.equal(r.status,403)
  }
  for (const n of ['example.com', 'evil.www.spawn.co', 'localhost', '127.0.0.1', '169.254.169.254'])
    await assert.rejects(net.lookup(n), { code: 'ENOTFOUND' })
})
test('the relay itself blocks hosts, ports and literals', async () => {
  for (const [h, p] of [['example.com', 443], ['www.spawn.co', 80], ['www.spawn.co', 22], ['127.0.0.1', 443], ['1.1.1.1', 443], ['WWW.SPAWN.CO', 443]])
    await assert.rejects(hello(raw, h, 'www.spawn.co', p), /blocked by the proxy/, h + p)
})
test('SNI must match and be TLS', async () => {
  await assert.rejects(hello(raw, 'www.spawn.co', 'example.com'), /blocked by the proxy/)
  const s = pipe(raw, 'www.spawn.co')
  s.write('GET / HTTP/1.1\r\n\r\n')
  await assert.rejects(new Promise((r, j) => s.on('error', j).on('end', r).resume()), /blocked by the proxy/)
})
test('no UDP', async () => {
  assert.equal(net.udp, undefined)
  await assert.rejects(new Promise((r, j) => raw.udp({ host: 'www.spawn.co', port: 443 }, { onMessage() {}, onClose: j })), /blocked/)
})
test('foreign origins and hosts are refused', async () => {
  const status = (h) => new Promise((resolve, reject) => {
    const r = http.get(relay.origin + '/spawn-relay/', { headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'AAAAAAAAAAAAAAAAAAAAAA==', ...h } }, (x) => { x.resume(); resolve(x.statusCode) })
    r.on('upgrade', (x, s) => { s.destroy(); resolve(101) }).on('error', reject)
  })
  assert.deepEqual([await status(headers), await status({}), await status({ Origin: 'https://evil.test' }), await status({ ...headers, Host: 'evil.test' })], [101, 403, 403, 403])
})
