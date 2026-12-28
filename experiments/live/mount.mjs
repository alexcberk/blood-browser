import { games, gameURL } from './catalog.mjs'

const width = 960, height = 600
export async function mount(root, { signal, url, title, onStatus = () => {}, onError = () => {} }) {
  signal.throwIfAborted()
  const id = Object.keys(games).find(id => gameURL(id) === url)
  if (!id) throw Error('Unknown Spawn game.')
  if (!WebAssembly.Suspending) throw Error('The Linux guest needs WebAssembly JSPI.')
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', title + ' on Spawn in Blood Browser')
  canvas.style.cssText = 'display:block;width:100%;max-height:100%;object-fit:contain;touch-action:none'
  const ctx = canvas.getContext('2d', { alpha: false })
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), { type: 'module' })
  return new Promise((resolve, reject) => {
    let stopped = false, frame = 0, move, animation
    let timer = setTimeout(() => fail(Error('Blood did not start within 90 seconds.')), 90000)
    function close() {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      cancelAnimationFrame(animation)
      signal.removeEventListener('abort', abort)
      worker.onerror = worker.onmessage = null
      worker.terminate()
      canvas.remove()
    }
    function fail(error) {
      if (stopped) return
      close()
      onError(error.message)
      reject(error)
    }
    function abort() { close(); reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    worker.onerror = event => fail(Error(event.message || 'Blood worker stopped.'))
    worker.onmessage = async ({ data }) => {
      if (stopped) return
      if (data.error) return fail(Error(data.error))
      if (data.status) return onStatus(data.status)
      if (data.diagnostic) return console.debug('[Blood]', data.diagnostic)
      try {
        const image = await createImageBitmap(new Blob([data.jpeg], { type: 'image/jpeg' }))
        if (stopped) { image.close(); return }
        ctx.drawImage(image, 0, 0)
        image.close()
        clearTimeout(timer)
        timer = setTimeout(() => fail(Error('No new Blood frame for 45 seconds.')), 45000)
        if (!frame++) {
          root.append(canvas)
          onStatus('Live · Spawn in Blood')
          resolve(close)
        }
        worker.postMessage({ ack: true })
      } catch (error) { fail(error) }
    }
    function input(event) { if (!stopped) worker.postMessage({ input: event }) }
    function pointer(event, type) {
      const r = canvas.getBoundingClientRect()
      const scale = Math.min(r.width / width, r.height / height)
      const x = Math.floor(width / 2 + (event.clientX - r.left - r.width / 2) / scale)
      const y = Math.floor(height / 2 + (event.clientY - r.top - r.height / 2) / scale)
      if (!canvas.hasPointerCapture(event.pointerId) && (x < 0 || y < 0 || x >= width || y >= height)) return
      return { type, x: Math.max(0, Math.min(width - 1, x)), y: Math.max(0, Math.min(height - 1, y)),
        pressed: Boolean(event.buttons & 1) }
    }
    function flush() {
      if (move) input(move)
      move = animation = undefined
    }
    canvas.onpointermove = e => {
      if (!e.isPrimary) return
      move = pointer(e, 'move')
      animation ??= requestAnimationFrame(flush)
    }
    canvas.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0) return
      const event = pointer(e, 'down')
      if (!event) return
      canvas.focus()
      canvas.setPointerCapture(e.pointerId)
      flush()
      input(event)
    }
    canvas.onpointerup = canvas.onpointercancel = e => {
      if (!e.isPrimary || !canvas.hasPointerCapture(e.pointerId)) return
      flush()
      input(pointer(e, e.type === 'pointerup' ? 'up' : 'cancel'))
      canvas.releasePointerCapture(e.pointerId)
    }
    canvas.onwheel = e => {
      const event = pointer(e, 'wheel')
      if (!event) return
      e.preventDefault()
      input({ ...event, dx: e.deltaX, dy: e.deltaY })
    }
    canvas.onkeydown = canvas.onkeyup = e => {
      if (e.metaKey || e.ctrlKey || e.key === 'Tab' || e.key === 'Escape') return
      e.stopPropagation()
      e.preventDefault()
      input({ type: e.type, key: e.key, code: e.code, vk: e.keyCode,
        shift: e.shiftKey, alt: e.altKey, repeat: e.repeat })
    }
    worker.postMessage({ id })
  })
}
