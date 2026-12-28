// A one-page host. The page's own script updates the document between frames.
import {readFileSync} from 'node:fs'
import {createPage} from './engine.js'

const asset = path => readFileSync(new URL('../../' + path, import.meta.url))
const module = new WebAssembly.Module(asset('out/berkos/browser.wasm'))
const font = asset('tests/corpus/assets/web.ttf')
const html = `<!doctype html>
<style>body { font: 24px sans-serif; padding: 24px; color: #143949 }</style>
<p id="line">Hello from BerkOS</p>
<script>
  document.addEventListener('keydown', function (event) {
    document.getElementById('line').textContent += event.key
  })
</script>`
const page = createPage(module, html, font, {width: 480, height: 240}, 25 * 65536)
const print = frame => console.log(frame.width + '×' + frame.height,
  frame.pixels.byteLength + ' RGBA bytes', new TextDecoder().decode(frame.content).trim())
print(page.first)
print(page.input({type: 'key', key: '!'}))
print(page.input({type: 'resize', width: 600, height: 300}))
