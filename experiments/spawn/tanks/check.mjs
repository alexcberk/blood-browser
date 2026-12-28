import {writeFile,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {native,openPage} from '../native.mjs'
import {loadGame,loopback} from './content.mjs'
import {boot} from './node-guest.mjs'
import {gameURL} from './guest.mjs'

const [bin,gameDir,output]=process.argv.slice(2)
if(!bin||!gameDir||!output)throw Error('Expected browser binary, game directory and private evidence directory')
await mkdir(output,{recursive:true,mode:0o700})
const files=await loadGame(gameDir)
const guestDir=process.env.BERKOS_GUEST
const browser=guestDir?await boot(guestDir,bin,files):await native(bin)
let server
try {
  if(!guestDir)server=await loopback(files)
  const page=await openPage(browser,720,450)
  browser.events?.on('Runtime.exceptionThrown',({exceptionDetails:d})=>console.log('Exception',d.exception?.description?.slice(0,460)||d.text))
  browser.events?.on('Runtime.consoleAPICalled',({type,args})=>{if(type==='error')console.log('Error',args.map(a=>a.description?.slice(0,250)||a.value?.slice?.(0,220)))})
  const started=Date.now()
  const nav=await page.send('Page.navigate',{url:server?.url??gameURL})
  if(nav.errorText)throw Error(nav.errorText)
  const read=async()=>JSON.parse(await page.evaluate('JSON.stringify(typeof soloStatus==="function"?soloStatus():{error:"no status",text:document.body.innerText})'))
  async function snapshot(label){
    const result=await read()
    console.log(label,Date.now()-started,JSON.stringify(result))
    const {data}=await page.send('Page.captureScreenshot',{format:'png'})
    await writeFile(join(output,label+'.png'),Buffer.from(data,'base64'))
    if(result.fault||result.error)throw Error(result.fault||result.error)
    return result
  }
  const deadline=Date.now()+15000
  for(;;){
    const state=await read()
    if(state.fault)throw Error(state.fault)
    if(state.ready)break
    if(Date.now()>=deadline)throw Error('The garage did not become ready: '+JSON.stringify(state))
    await delay(125)
  }
  await snapshot('garage')
  const select=async(x,y,label)=>{
    await page.click(x,y)
    await delay(225)
    return snapshot(label)
  }
  assert.equal((await select(154,131,'berry')).kit,1)
  assert.equal((await select(564,402,'maps')).garage,1)
  assert.equal((await select(360,110,'fjord')).mapPick,2)
  const start=await select(565,407,'start')
  assert.deepEqual([start.phase,start.turn,start.side],[0,1,0])
  const move=await select(161,297,'jump')
  assert.notEqual(move.track[0],start.track[0])
  assert.equal((await select(380,300,'wrecker')).ammo,1)
  const press=type=>page.send('Input.dispatchMouseEvent',{type,x:641,y:395,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1})
  await press('mousePressed')
  await delay(720)
  await press('mouseReleased')
  const fired=await snapshot('shot')
  assert.equal(fired.phase,1)
  assert(fired.power>0)
  let reply=false
  for(let i=0;i<64;i++){
    await delay(250)
    const current=await read()
    if(current.fault)throw Error(current.fault)
    if(!reply&&current.turn===2&&current.phase===1){
      reply=true
      await snapshot('cpu')
    }
    if(current.turn>2)break
  }
  const end=await snapshot('return')
  assert(reply)
  assert.deepEqual([end.phase,end.turn,end.side],[0,3,0])
} finally { server?.close();await browser.close() }
