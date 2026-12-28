const screen = document.querySelector('#screen')
const loading = document.querySelector('#loading')
const stage = document.querySelector('#stage')
const restart = document.querySelector('#restart')
const queue = []
let worker, timer, active, last
let restartRequested = false
function stop() {
  clearTimeout(timer)
  worker?.terminate()
  worker = null
  screen.onload = null
}
function fail(message) {
  stop()
  restart.disabled = false
  loading.textContent = message
  screen.hidden = true
  loading.hidden = false
}
function deadline(ms) {
  clearTimeout(timer)
  timer = setTimeout(() => fail('No response from the guest. Restart to try again.'), ms)
}
function requestFrame() {
  if (!worker) return
  deadline(20000)
  worker.postMessage(restartRequested ? 'restart' : queue.splice(0))
  restartRequested = false
}
function next() {
  clearTimeout(timer)
  requestAnimationFrame(requestFrame)
}
function pointer(event, type) {
  const rect = screen.getBoundingClientRect()
  const x = Math.max(0, Math.min(719, Math.floor((event.clientX - rect.left) * 720 / rect.width)))
  const y = Math.max(0, Math.min(449, Math.floor((event.clientY - rect.top) * 450 / rect.height)))
  last = { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 }
  if (type === 'mouseMoved' && queue.at(-1)?.type === type) queue.pop()
  queue.push(last)
}
screen.onpointerdown = event => {
  if (active != null || event.button !== 0 || queue.length > 20) return
  active = event.pointerId
  screen.setPointerCapture(active)
  pointer(event, 'mousePressed')
}
screen.onpointermove = event => {
  if (event.pointerId === active) pointer(event, 'mouseMoved')
}
screen.onpointerup = event => {
  if (event.pointerId !== active) return
  active = null
  pointer(event, 'mouseReleased')
}
function release(event) {
  if (active == null || (event.pointerId != null && event.pointerId !== active)) return
  active = null
  queue.push({ ...last, type: 'mouseReleased', buttons: 0 })
}
screen.onlostpointercapture = screen.onpointercancel = release
screen.oncontextmenu = event => event.preventDefault()
screen.onerror = () => fail('Could not decode the guest display.')
addEventListener('blur', release)
addEventListener('pagehide', stop)
restart.disabled = true
restart.onclick = () => {
  if (!worker) return location.reload()
  restartRequested = true
  restart.disabled = true
  active = null
  queue.length = 0
  screen.hidden = true
  loading.hidden = false
  loading.textContent = 'Restarting the duel'
  stage.textContent = 'Offline · ARM64 Linux'
}

if (!WebAssembly.Suspending) {
  fail('This guest needs a browser with WebAssembly JSPI.')
} else {
  deadline(60000)
  worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' })
  worker.onerror = event => fail(event.message || 'Guest worker failed')
  worker.onmessage = ({ data }) => {
    if (data.error) return fail(data.error)
    if (data.status) {
      loading.textContent = data.status
      return
    }
    if (data.next || restartRequested) return next()
    screen.onload = () => {
      if (restartRequested) return next()
      restart.disabled = false
      loading.hidden = true
      screen.hidden = false
      const s = data.state
      const label = s.phase === 4 ? (s.garage ? 'Select a map' : 'Select a tank') :
        s.phase === 3 ? 'Duel finished' : 'Turn ' + s.turn + ' · ' +
          (s.side === 1 ? 'CPU' : s.phase ? 'Shot in flight' : 'Your move')
      if (stage.textContent !== label) stage.textContent = label
      next()
    }
    screen.src = data.image
  }
}
