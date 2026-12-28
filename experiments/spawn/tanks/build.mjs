// Run with Bun from the isolated experiment. Source and builds stay outside Git.
import {resolve, join} from 'node:path'
import {mkdir, readFile, writeFile, readdir} from 'node:fs/promises'
import {createHash} from 'node:crypto'

const [source,art,dest,meadow]=process.argv.slice(2)
if(!dest) throw Error('Pass berk-tanks, kit/art, the private output directory and optionally the Sugar Sky PNG')
const game=resolve(source), out=resolve(dest)
const build=await Bun.build({
  entrypoints:[join(import.meta.dirname,'play.js')],
  target:'browser',format:'iife',minify:false,sourcemap:'none',
  plugins:[{name:'solo',setup(builder){
    builder.onResolve({filter:/^game\/[a-z]+\.js$/},args=>({path:join(game,args.path.slice(5))}))
    builder.onResolve({filter:/^lib\/sound$/},()=>({path:join(import.meta.dirname,'silent.js')}))
  }}]
})
if(!build.success) throw new AggregateError(build.logs)
if(build.outputs.length!==1)throw Error('Expected one self-contained game script')
const code=await build.outputs[0].text()
const urls=new Set(code.match(/cdn\/value\.[a-f0-9]{64}\.png/g) || [])
if(!urls.size)throw Error('No background references in game')
await mkdir(join(out,'cdn'),{recursive:true,mode:0o700})
const assets=new Set()
const meadowName='23c7a565f0bb6cdb06a419cd9f5f056e064ccff87d8efb474203d474a9878c79'
const meadowDigest='6f63f757238e1906a57f7356f76ad2a2eb1720f0509920fd59f62404265b5279'
const paintings=(await readdir(art,{recursive:true})).filter(file=>file.endsWith('.png')).map(file=>join(art,file))
if(meadow)paintings.push(meadow)
for(const file of paintings) {
  const bytes=await readFile(file)
  const hash=createHash('sha256').update(bytes).digest('hex')
  // The original meadow's CDN identifier differs from the digest of its served PNG.
  const name=hash===meadowDigest?meadowName:hash
  const path='cdn/value.'+name+'.png'
  if(file===meadow&&name!==meadowName)throw Error('Unrecognized Sugar Sky image')
  if(!urls.has(path))continue
  await writeFile(join(out,path),bytes,{mode:0o600})
  assets.add(path)
}
const html=`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, user-scalable=no">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; base-uri 'none'; form-action 'none'">
<title>Berk Tanks · Solo</title>
<style>html,body{background:#111129;margin:0;width:100%;height:100%;overflow:hidden}canvas{display:block;touch-action:none}#fault{position:fixed;left:1em;top:1em;color:#fff;font:16px system-ui}</style>
<canvas id="play" width="720" height="450" tabindex="0" aria-label="Berk Tanks. Select a tank, choose a map and play the CPU."></canvas>
<output id="fault" role="alert"></output><script src="/solo.js"></script></html>`
await writeFile(join(out,'index.html'),html,{mode:0o600})
await writeFile(join(out,'solo.js'),code,{mode:0o600})
await writeFile(join(out,'assets.json'),JSON.stringify([...assets].sort()),{mode:0o600})
console.log('Berk Tanks local build',code.length,'JS bytes,',assets.size,'of',urls.size,'background files')
