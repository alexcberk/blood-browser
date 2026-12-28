// Local inspection only. Expose the exact package and guest dependencies under a new path each run.
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { loadGame, loopback } from './content.mjs'
import { libraries } from './guest.mjs'

const [directory, game, seconds = '300'] = process.argv.slice(2)
if (!directory || !game || !/^\d+$/.test(seconds) || +seconds < 1 || +seconds > 1800) {
  throw Error('Expected provisioned guest directory, private build directory and optional lifetime in seconds (1–1800)')
}
const files = new Map()
const local = name => new URL(name, import.meta.url)
const add = async (key, path, type = 'text/javascript; charset=utf-8') => {
  files.set(key, { body: await readFile(path), type })
}
await add('/', local('view.html'), 'text/html; charset=utf-8')
await add('/view.css', local('view.css'), 'text/css')
await add('/page.mjs', local('../page.mjs'))
for (const name of ['worker.mjs', 'view.mjs', 'guest.mjs', 'files.mjs']) {
  await add('/tanks/' + name, local(name))
}
await add('/cdp.js', resolve(directory, 'cdp.js'))
for (const name of ['web.mjs', '_chunks/core.mjs', '_chunks/rolldown-runtime.mjs', '_chunks/client.mjs']) {
  await add('/vendor/' + name, resolve(directory, 'vendor', name))
}
for (const name of ['unkernel.wasm', 'blood-browser', ...libraries]) {
  await add('/vendor/' + name, resolve(directory, 'vendor', name),
    name.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream')
}
for (const [path, file] of await loadGame(game)) files.set('/game' + path, file)
const server = await loopback(files, {
  prefix: '/' + randomUUID(),
  headers: {
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; img-src data:; style-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  },
})
console.log('Local guest', server.url, 'PID', process.pid)
const timer = setTimeout(stop, +seconds * 1000)
function stop() {
  clearTimeout(timer)
  server.close()
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)
