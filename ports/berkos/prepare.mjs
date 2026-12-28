import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { prepareHeap } from './prepare-heap.mjs'

// Blood 0.0.25's HTTP package also has a dependency named html.
for (const path of ['pkg/html/package.blood', 'pkg/engine/package.blood']) {
  const contents = readFileSync(path, 'utf8')
  if (contents.split('name: "html"').length !== 2) throw Error('Review the HTML dependency.')
  writeFileSync(path, contents.replace('name: "html"', 'name: "browserhtml"'))
}
let reads = 0, writes = 0
for (const dir of ['pkg/html','pkg/engine']) {
  for (const file of readdirSync(dir, {recursive:true})) {
    if (!file.endsWith('.blood') || file.endsWith('_tests.blood')) continue
    const path = dir + '/' + file
    const before = readFileSync(path,'utf8')
    let after = before.replace(/^namespace html\b/gm,'namespace browserhtml')
      .replace(/\bhtml\.(?=[A-Z]|[a-z_0-9]+\()/g,'browserhtml.')
    if (dir === 'pkg/engine') {
      const heap = prepareHeap(file, after)
      reads += heap.reads
      writes += heap.writes
      after = heap.source
    }
    if (before !== after) writeFileSync(path,after)
  }
}
if (reads !== 202 || writes !== 88) throw Error('Review the JS heap access sites.')

// Both the renderer and the network stack use this pure site helper.
const jar = readFileSync('pkg/netio/jar.blood', 'utf8')
const site = jar.match(/^(?:\/\/\/[^\n]*\n)*pub fn cookie_site\(url: str\) -> str \{[^]*?^\}$/gm)
if (site?.length !== 1) throw Error('Review the upstream cookie_site declaration.')
writeFileSync('pkg/net/berkos_site.blood', 'namespace net\n\n' + site[0] + '\n', {flag:'wx'})
writeFileSync('pkg/netio/jar.blood', jar.replace(site[0], ''))

// Fetches run asynchronously on the host. Pump network and script events on
// the same worker, so neither side may wait for the other to wake a thread.
const protocol = readFileSync('pkg/net/protocol.blood', 'utf8')
const blocking = 'match move h.rx.recv_timeout(timeout_ns)'
if (protocol.split(blocking).length !== 2) throw Error('Review Handle.next.')
writeFileSync('pkg/net/protocol.blood', protocol.replace(blocking, 'match move h.rx.try_recv()'))
const adapter = readFileSync(fileURLToPath(new URL('transport.blood', import.meta.url)), 'utf8')
const io = 'pkg/netio/io.blood'
writeFileSync(io, readFileSync(io, 'utf8') + '\n' + adapter.replace('namespace net',''))

// The release targets Blood 0.0.21. Version 0.0.25 enforces field visibility
// on reads that already cross package boundaries in layout, paint and web.
// Adjust those declarations in the disposable build only. The Wasm exports
// still expose just browser_run, memory and the runtime entry points.
function exposeReads(path, fields) {
  let source = readFileSync(path, 'utf8')
  for (const field of fields) {
    const declaration = '    priv ' + field + '\n'
    if (source.split(declaration).length !== 2) throw Error('Review the upstream field ' + field)
    source = source.replace(declaration, '    pub ' + field + '\n')
  }
  writeFileSync(path, source)
}
exposeReads('pkg/css/engine.blood', ['parent: u32', 'props: Fields'])
exposeReads('pkg/dom/dom.blood', ['id_heads: Vec<base.NodeId> = []', 'id_next: base.NodeId = base.NO_NODE'])
