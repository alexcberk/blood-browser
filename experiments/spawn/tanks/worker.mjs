import { guest, gameURL, libraries } from './guest.mjs'
import { readGame } from './files.mjs'
import { openPage } from '../page.mjs'
import { checkSupport, createKernel, fetchRoutes } from '../vendor/web.mjs'
import { connect } from '../cdp.js'

let browser
async function read(path) {
  const response = await fetch(new URL('../' + path, import.meta.url), {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(15000),
  })
  if (!response.ok) throw Error('Missing local file ' + path)
  return new Uint8Array(await response.arrayBuffer())
}
const status = message => postMessage({ status: message })
async function run() {
  const support = await checkSupport()
  if (!support.ok) throw Error(support.problems.join(' '))
  status('Loading the browser and game')
  const pkg = {}
  const [kernel, files] = await Promise.all([
    read('vendor/unkernel.wasm'),
    readGame(name => read('game/' + name)),
    ...[...libraries, 'blood-browser'].map(async name => {
      pkg[name] = await read('vendor/' + name)
    }),
  ])
  browser = await guest({ createKernel, fetchRoutes, connect, kernel, pkg, files, status })
  const page = await openPage(browser, 720, 450)
  status('Opening the garage')
  const nav = await page.send('Page.navigate', { url: gameURL })
  if (nav.errorText) throw Error(nav.errorText)
  let previous = -1
  let deadline = performance.now() + 15000
  async function frame(events) {
    if (events === 'restart') {
      status('Opening the garage')
      await page.send('Page.reload', { ignoreCache: true })
      previous = -1
      deadline = performance.now() + 15000
      return postMessage({ next: true })
    }
    for (const params of events) await page.send('Input.dispatchMouseEvent', params)
    // Read the actual canvas and its state together, without compositing another screenshot.
    const packet = await page.evaluate(`(() => {
      if (typeof soloStatus !== "function") return {}
      const state = soloStatus()
      if (!state.ready || state.draws === ${previous}) return { state }
      return { state, image: document.getElementById("play").toDataURL("image/jpeg", .87) }
    })()`)
    const { state, image } = packet
    if (state?.fault) throw Error(state.fault)
    if (!state?.ready) {
      if (performance.now() > deadline) throw Error('The game did not finish loading')
      return postMessage({ next: true })
    }
    if (!image) return postMessage({ next: true })
    previous = state.draws
    postMessage({ image, state })
  }
  // The display requests another frame only after its previous image has loaded.
  onmessage = ({ data }) => frame(data).catch(fail)
  await frame([])
}
async function fail(error) {
  onmessage = null
  postMessage({ error: error.message })
  await browser?.close().catch(() => {})
}
run().catch(fail)
