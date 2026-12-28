import { native,openPage } from './native.mjs'
import { startFixture } from './fixture.mjs'
import { strict as assert } from 'node:assert'
import { setTimeout as delay } from 'node:timers/promises'

const browser=await native(process.argv[2] || './out/blood-browser')
const stock=!process.argv.includes('--no-driver-debug')
try {
  const fixture=await startFixture()
  try {
    const page=await openPage(browser,720,480)
    await page.send('Page.navigate',{url:fixture.url})
    await delay(850)
    await page.click(160,90)
    for(const type of ['keyDown','keyUp'])await page.send('Input.dispatchKeyEvent',{type,key:'a',code:'KeyA',windowsVirtualKeyCode:65})
    await delay(220)
    const result=JSON.parse(await page.evaluate('JSON.stringify({mainGL,workerGL,samples})'))
    for (const group of [result.mainGL,result.workerGL]){
      assert.equal(group.length,2)
      for(const row of group) {
        assert.equal(row.renderer,'Blood software rasterizer')
        assert.deepEqual([row.advertised,row.debugAccess],[stock,stock])
        assert.equal(row.diagnostic,stock?row.renderer:null)
        assert.equal(row.diagnosticError,stock?0:1280)
        assert.deepEqual(row.pixel,[0,255,0,255])
        assert.equal(row.drawError,0)
      }
    }
    assert.deepEqual(result.samples.map(e=>e.kind),['ready','click','key'])
    assert(result.samples.at(-1).frames>result.samples[0].frames)
    console.log(JSON.stringify(result))
  } finally { fixture.close() }
} finally { await browser.close() }
