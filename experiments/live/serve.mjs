import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join, extname, resolve } from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { attachSpawnRelay } from './relay.mjs'
import { RELAY_PATH } from './hosts.js'
import { libraries } from './catalog.mjs'

const live = fileURLToPath(new URL('.', import.meta.url))
const modules = new Set(['worker.mjs', 'mount.mjs', 'device.mjs', 'graphics.mjs', 'commands.mjs', 'gpu-api.mjs', 'webtransport-api.mjs',
  'kernel.mjs', 'catalog.mjs', 'wire.mjs', 'net.js', 'hosts.js'])
const guest = new Set([...libraries, 'web.mjs', 'unkernel.wasm', '_chunks/core.mjs',
  '_chunks/rolldown-runtime.mjs', '_chunks/client.mjs'])
const types = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm',
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.json': 'application/json',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon'
}

// Use only a clean export of the website as the public directory.
export async function serve({ site, vendor, sdk, binary, seconds = 300, log = console.log }) {
  if (!Number.isInteger(seconds) || seconds < 10 || seconds > 1800) throw RangeError('Invalid session lifetime')
  const maxMs = seconds * 1000
  const { policyBackend } = await import(pathToFileURL(join(vendor, 'web.mjs')))
  const { directBackend } = await import(pathToFileURL(join(sdk, 'js/node/net.ts')))
  for (const name of [join(site, 'index.html'), join(site, 'apps/browser.js'), binary, join(vendor, 'unkernel.wasm')]) {
    if (!(await stat(name)).isFile()) throw Error('Missing ' + name)
  }
  function file(pathname) {
    if (!/^\/[\w.\/-]*$/.test(pathname) || pathname.includes('..') || pathname.includes('/.')) return
    // BerkOS versions public assets at the HTTP layer.
    pathname = pathname.replace(/^\/v[0-9]+\//, '/')
    if (pathname === '/guest/vendor/blood-browser') return binary
    if (pathname.startsWith('/guest/vendor/')) {
      const key = pathname.slice('/guest/vendor/'.length)
      if (guest.has(key)) return join(vendor, key)
      return
    }
    if (pathname.startsWith('/live/')) {
      const key = pathname.slice('/live/'.length)
      if (modules.has(key)) return join(live, key)
      return
    }
    if (pathname === '/') return join(site, 'index.html')
    if (Object.hasOwn(types, extname(pathname))) return join(site, pathname)
  }
  async function route(req, res) {
    if (!hosts.includes(req.headers.host) || !['HEAD', 'GET'].includes(req.method))
      return res.writeHead(403).end()
    if (relay.handle(req, res)) return
    const name = file(new URL(req.url, origins[0]).pathname)
    if (!name) return res.writeHead(404).end()
    const info = await stat(name)
    if (!info.isFile()) return res.writeHead(404).end()
    res.writeHead(200, {
      'Content-Type': types[extname(name)] || 'application/octet-stream',
      'Content-Length': info.size,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; " +
        "worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
        "font-src 'self'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; " +
        "connect-src 'self' " + hosts.map(host => 'ws://' + host).join(' '),
    })
    if (req.method === 'HEAD') return res.end()
    createReadStream(name).on('error', () => res.destroy()).pipe(res)
  }
  const server = createServer((req, res) => route(req, res).catch(() => res.writeHead(404).end()))
  server.on('upgrade', (req, socket) => { if (req.url !== RELAY_PATH) socket.destroy() })
  server.headersTimeout = 5000
  server.requestTimeout = 15000
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const hosts = ['127.0.0.1', 'localhost'].map(host => host + ':' + server.address().port)
  const origins = hosts.map(host => 'http://' + host)
  const relay = attachSpawnRelay(server, { policyBackend, directBackend, origins, maxMs, log })
  const stop = () => {
    clearTimeout(timer)
    relay.close()
    server.close()
    server.closeAllConnections()
  }
  const timer = setTimeout(stop, maxMs)
  return { origin: origins[0], stop }
}

if (import.meta.main) {
  const [site, vendor, sdk, binary, seconds = '300'] = process.argv.slice(2)
  if (!binary) throw Error('Expected the exported public folder, vendor folder, unkernel source and Blood binary')
  const { origin, stop } = await serve({ site: resolve(site), vendor: resolve(vendor),
    sdk: resolve(sdk), binary: resolve(binary), seconds: Number(seconds) })
  console.log(origin + '/#browser/tanks')
  process.once('SIGINT', stop).once('SIGTERM', stop)
}
