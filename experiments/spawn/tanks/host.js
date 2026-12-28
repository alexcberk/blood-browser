const surface=document.querySelector('#play')
const output=surface.getContext('2d',{alpha:false})
const callbacks=new Map()
const noop=()=>{}
const motion=globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches===true
export const things=[]
export const input={down:false,x:0,y:0}
export const clock={now:0}
export const player={reduceMotion:motion,reduceFlashing:motion}
export const stats={draws:0,art:0,missing:0,requested:0}
const view={width:surface.width,height:surface.height,safeArea:[0,0,surface.width,surface.height],cutouts:[]}
export function emit(event,arg){for(const fn of callbacks.get(event)||[])fn(arg)}
async function bytes(name){
  if(!/^cdn\/value\.[a-f0-9]{64}\.png$/.test(name))throw Error('Unknown background')
  stats.requested++
  const response=await fetch('/'+name,{credentials:'omit',redirect:'error'})
  if(response.ok){stats.art++;return new Uint8Array(await response.arrayBuffer())}
  // A missing postcard still gets the map's sky colour behind its terrain.
  stats.missing++
  const sky=document.createElement('canvas')
  sky.width=64;sky.height=36
  const g=sky.getContext('2d')
  g.fillStyle='#7bb4ed'
  g.fillRect(0,0,64,36)
  return Uint8Array.from(atob(sky.toDataURL().split(',')[1]),s=>s.charCodeAt(0))
}
function resize(){
  const w=Math.max(1,innerWidth),h=Math.max(1,innerHeight)
  const scale=Math.min(w/view.width,h/view.height)
  surface.style.width=view.width*scale+'px'
  surface.style.height=view.height*scale+'px'
  surface.style.marginLeft=(w-view.width*scale)/2+'px'
  surface.style.marginTop=(h-view.height*scale)/2+'px'
}
resize()
addEventListener('resize',resize)
Object.assign(globalThis,{
  time:clock,me:player,pointer:input,canvas:view,room:{},files:{bytes},haptic:noop,
  page:{breather:noop,moment:noop},
  having:(...names)=>things.filter(thing=>names.every(name=>name in thing)),
  spawn:thing=>{things.push(thing);return thing},
  on(event,fn){if(!callbacks.has(event))callbacks.set(event,[]);callbacks.get(event).push(fn)},
  gpu:{writeTexture(bitmap){
    output.drawImage(bitmap,0,0,view.width,view.height)
    stats.draws++
  }}
})
export function bindInput(step) {
  let active=null
  function update(event,down){
    const rect=surface.getBoundingClientRect()
    input.x=(event.clientX-rect.left)*view.width/rect.width
    input.y=(event.clientY-rect.top)*view.height/rect.height
    input.down=down
    step()
  }
  surface.addEventListener('pointerdown',event=>{
    if(active!==null||event.button!==0)return
    active=event.pointerId
    try{surface.setPointerCapture(event.pointerId)}catch{}
    update(event,true)
  })
  surface.addEventListener('pointermove',event=>{if(event.pointerId===active)update(event,true)})
  for(const key of ['pointerup','pointercancel','lostpointercapture'])surface.addEventListener(key,event=>{
    if(event.pointerId!==active)return
    active=null;update(event,false)
  })
  addEventListener('blur',()=>{
    if(active!==null){active=null;input.down=false;step()}
  })
}
