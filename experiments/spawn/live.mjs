import {native,openPage} from './native.mjs'
import {startFixture} from './fixture.mjs'
import {writeFile} from 'node:fs/promises'
import {setTimeout as delay} from 'node:timers/promises'
import {resolve} from 'node:path'

const [bin,id,kind]=process.argv.slice(2)
if(!['fixture','berk-tanks','berk-ball','learn-chess','saber-budokai','unwrapped','judah-s-journey'].includes(id)) throw Error('Unknown case')
if(!['original','metal'].includes(kind))throw Error('Select original or metal')
const browser=await native(bin)
let fixture,host
const prefix=resolve(process.env.EVIDENCE||'.',kind+'-'+id)
const log=[]
try {
  const page=await openPage(browser)
  if(kind==='metal')host=await (await import('./metal.mjs')).metal(browser,page)
  if(id==='fixture')fixture=await startFixture()
  const url=fixture?fixture.url:'https://www.spawn.co/@alexcberk/'+id
  browser.events.on('Runtime.exceptionThrown',({exceptionDetails:d})=>{
    console.log('Exception type',d.exception?.className?.slice(0,40))
  })
  const nav=await page.send('Page.navigate',{url})
  if(nav.errorText)throw Error(nav.errorText)
  if(fixture){
    await delay(300)
    console.log('Host binding',await page.evaluate('JSON.stringify([isSecureContext,typeof navigator.gpu,typeof __bloodMetal])'))
    await page.evaluate(`globalThis.probe='pending'; (async()=>{
      let a=await navigator.gpu.requestAdapter()
      let d=await a.requestDevice()
      await d.queue.onSubmittedWorkDone()
      d.destroy()
      return [a.info.vendor,a.info.architecture,a.info.isFallbackAdapter]
    })().then(x=>probe=x,e=>probe=e.message);void 0`)
  }
  for(const time of fixture?[1200]:[4200,6200,5800]){
    await delay(time)
    const state=JSON.parse(await page.evaluate(`JSON.stringify({title:document.title,body:document.body.innerText.slice(0,165),frames:document.querySelectorAll('iframe').length,gpu:typeof navigator.gpu,probe:globalThis.probe})`))
    const origins=t=>[new URL(t.frame.url).origin,(t.childFrames||[]).map(origins)]
    state.origins=origins((await page.send('Page.getFrameTree')).frameTree)
    state.gpuStats=host?{...host.stats}:null
    console.log(JSON.stringify(state))
    log.push(state)
    const {data}=await page.send('Page.captureScreenshot',{format:'png'})
    await writeFile(prefix+'-'+log.length+'.png',Buffer.from(data,'base64'),{mode:0o600})
  }
  await writeFile(prefix+'.json',JSON.stringify(log,null,2),{mode:0o600})
} finally {
  host?.close()
  fixture?.close()
  await browser.close()
}
