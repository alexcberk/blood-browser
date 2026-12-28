export async function limit(promise, ms, label) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label+' timed out')), ms)
    })])
  } finally { clearTimeout(timer) }
}

export async function openPage(browser,width=1280,height=720) {
  const {targetId}=await browser.send('Target.createTarget',{url:'about:blank'})
  const {sessionId}=await browser.send('Target.attachToTarget',{targetId,flatten:true})
  const send=(method,params)=>browser.send(method,params,sessionId)
  await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false})
  await send('Page.enable')
  await send('Runtime.enable')
  const evaluate=async expression=>{
    const data=await send('Runtime.evaluate',{expression,returnByValue:true})
    if(data.exceptionDetails)throw Error('Page expression failed: '+data.exceptionDetails.text)
    return data.result.value
  }
  async function click(x,y){
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y})
    for(const type of ['mousePressed','mouseReleased'])await send('Input.dispatchMouseEvent',{type,x,y,button:'left',buttons:type==='mousePressed'?1:0,clickCount:1})
  }
  return {send,evaluate,click,sessionId}
}
