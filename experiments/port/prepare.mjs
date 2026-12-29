// Prepare the pinned browser tree in a throwaway build directory.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import { prepareHeap } from './prepare-heap.mjs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const src = dirname(fileURLToPath(import.meta.url))
const read = path => readFileSync(path, 'utf8')
const write = (path, text) => writeFileSync(path, text)
const overlay = file => read(join(src,file))
const change = (path,a,b) => {
  const old = read(path)
  if (!old.includes(a)) throw Error('Unexpected pinned source in ' + path + ': ' + a.slice(0,80))
  write(path,old.replace(a,()=>b))
}
if (resolve('.') === resolve(src,'../..')) throw Error('Use a disposable build directory.')
let reads = 0, writes = 0
for (const file of readdirSync('pkg/engine', {recursive:true})) {
  if (!file.endsWith('.blood') || file.endsWith('_tests.blood')) continue
  const path = 'pkg/engine/' + file
  const before = read(path)
  const heap = prepareHeap(file, before)
  reads += heap.reads
  writes += heap.writes
  if (before !== heap.source) write(path, heap.source)
}
if (reads !== 202 || writes !== 88) throw Error('Review the JS heap access sites.')
const net = 'pkg/net/'
const port = 'pkg/berkweb/'
mkdirSync(port,{recursive:true})
write(port+'sockets.blood',overlay('sockets.blood'))
// Share the ordinary connection and command dispatcher with the OS poll loop.
const io = 'pkg/netio/io.blood'
const loop = read(io)
const start = loop.indexOf('        io.now = std.sys.Clock.now()\n        io.unix',loop.indexOf('priv fn io_loop('))
const end = loop.indexOf('\n    }\n}',start)
if (start < 0 || end < 0) throw Error('Missing net dispatcher')
const body = loop.slice(start,end)
change(io,body,'        io.dispatch_events(cmds,evs)\n        if io.quit { return }')
write(io,read(io)+'\npriv fn Io.dispatch_events(mut io: Io, cmds: std.sync.Channel<Cmd>, evs: Vec<std.sys.PollEvent>)\n'+
      '    needs { std.sys.Fs, std.sys.Net, std.sys.Poll, std.sys.Clock, std.sys.Random, std.sys.TlsRoots, std.sys.Process } {\n'+body+'\n}\n')
write(io,read(io)+'\n'+overlay('transport.blood').replace('namespace net',''))
const conn = 'pkg/netio/conn.blood'
const ask = read(conn).match(/        \.Ask => \{[\s\S]*?io\.dns_ask\(host\)\n        \}/)[0]
change(conn,ask,'        .Ask => io.conns[ci.to_u64()].asking = net.own(host)')
// A cooperative page cannot block the same thread to read its cookie jar.
// Hand the jar to the current side, preserving the origin and HttpOnly checks.
const jar = 'pkg/netio/jar.blood', headers = 'pkg/netio/headers.blood'
const site = read(headers).match(/pub fn site_rel\([\s\S]*?\n\}/)[0]
change(headers,site,'')
const split = read(jar).indexOf('pub fn Io.document_cookie')
const access = read(jar).slice(split)
write(net+'jar.blood',read(jar).slice(0,split).replace('priv fn strangers(', 'pub fn strangers(')
  .replace('priv list: Vec<Cookie>','priv list: Vec<Cookie> = []')
  .replace('    if http.parse_date(s) is .Some(t) { return .Some(t.ns / 1000000000) }\n','')+
  site+'\n'+access.replace('Io.document_cookie(mut io: Io,','Jar.document_cookie(mut jar: Jar, unix: i64,')
    .replaceAll('io.jar.','jar.').replaceAll('io.unix','unix'))
write(jar,'namespace net\n\n'+access.slice(0,access.indexOf('{'))+
  '{\n    io.jar.document_cookie(io.unix,url,set,top,above)\n}\n')
const handle = net+'protocol.blood'
change(handle,'pub linear struct Handle {','pub linear struct Handle {\n    pub jar: Jar = Jar {}')
change(handle,'match move h.rx.recv_timeout(timeout_ns)', 'match move h.rx.try_recv()')
const storage = 'pkg/engine/web/storage_area.blood'
const cookie = read(storage).match(/priv fn cookies\([\s\S]*?\n\}/)[0]
change(storage,cookie,`priv fn cookies(mut h: Host, line: str) -> str {
    if h.io.waker.is_none() { return "" }
    let top = request_client(h,frame_top(h,h.at))
    let above = frames_between(h,h.at)
    let unix = (h.io.now_ms()/1000.0).to_i64()
    h.io.jar.document_cookie(unix,h.doc.url,line,top,above)
}`)
for(const name of ['package','main']) write(port+name+'.blood',overlay(name+'.blood'))
function functions(path,names) {
  const source = read('pkg/app/'+path+'.blood')
  return names.map(name=>{
    const begin = source.indexOf('priv fn '+name+'(')
    if(begin<0) throw Error('Missing browser control '+name)
    return source.slice(begin,source.indexOf('\n}',begin)+2)
  }).join('\n\n')
}
write(port+'input.blood',['namespace berkweb','priv struct NodeAt { doc: u32, node: base.NodeId }',
  functions('control',['hit_at']),functions('cdp_input',['key_doc','follow_focus']),
  functions('cdp_json',['j_str','j_bool','j_num']),
  functions('display',['display_input','display_packets','display_diagnostic'])].join('\n\n')+'\n')
