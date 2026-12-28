// The offline engine uses one pure helper defined alongside the native cookie
// jar. Bring that declaration across unchanged, without bringing in netio.
import { readFileSync, writeFileSync } from 'node:fs'

const jar = readFileSync('pkg/netio/jar.blood', 'utf8')
const site = jar.match(/^pub fn cookie_site\(url: str\) -> str \{[^]*?^\}$/gm)
if (site?.length !== 1) throw Error('Review the upstream cookie_site declaration.')
writeFileSync('pkg/net/berkos_site.blood', 'namespace net\n\n' + site[0] + '\n', {flag:'wx'})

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
