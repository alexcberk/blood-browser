import { createKernel, checkSupport, policyBackend, wispBackend } from '/guest/vendor/web.mjs'
import { spawnNet, spawnCa } from './net.js'
import { displayGPU } from './device.mjs'
import { driverSource } from './graphics.mjs'
import { startDisplay, loadGuest } from './kernel.mjs'
import { gameURL } from './catalog.mjs'

let vm, net, display, closed = false, booting = false
const status = status => postMessage({ status })
const diagnostic = detail => postMessage({ diagnostic: detail })
async function shutdown() {
  if (closed) return
  closed = true
  try { await display?.close() } finally {
    net?.close()
    await vm?.stop()
    self.close()
  }
}
function failure(error) {
  if (closed) return
  postMessage({ error: error.message || 'Blood Browser terminated.' })
  shutdown().catch(() => {})
}
async function boot(id) {
  gameURL(id)
  const support = await checkSupport()
  if (!support.ok) throw Error(support.problems.join(' '))
  if (!navigator.gpu) throw Error('WebGPU is unavailable in this browser worker.')
  status('Loading Blood Browser')
  const mounts = await loadGuest(async file => {
    const response = await fetch('/guest/vendor/' + file, { signal: AbortSignal.timeout(45000) })
    if (!response.ok) throw Error('Missing ' + file)
    return new Uint8Array(await response.arrayBuffer())
  }, spawnCa(), driverSource(navigator.gpu,false,true))
  net = spawnNet(wispBackend, { policyBackend, log: msg => {
    if (/^refused DNS [a-z0-9.-]{1,128}$/.test(msg)) diagnostic(msg)
  } })
  status('Starting Linux')
  vm = await createKernel({ worker: false, memoryMiB: 768, mounts, net })
  display = await startDisplay({
    vm, id, failure, status: message => {
      diagnostic(message)
      if (message === 'Linux ARM64') status('Opening Spawn in Blood')
      if (message.startsWith('http ')) status('Spawn · ' + message.toUpperCase())
    },
    graphics: reply => displayGPU(navigator.gpu, reply, diagnostic),
    screen: jpeg => postMessage({ jpeg }, [jpeg.buffer]),
  })
}
self.onmessage = ({ data }) => {
  if (closed) return
  if (data.id && !booting) {
    booting = true
    boot(data.id).catch(failure)
  } else if (data.close) shutdown().catch(failure)
  else if (data.ack) display?.ack().catch(failure)
  else if (data.input) display?.input(data.input).catch(failure)
}
