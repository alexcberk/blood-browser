import {things,player,input,clock,bindInput,emit,stats} from './host.js'
import * as arena from 'game/arena.js'
import * as duel from 'game/duel.js'
import * as pilot from 'game/pilot.js'
import * as arrival from 'game/arrival.js'
import {skyVersion} from 'game/daybreak.js'

function component({schema,starts={}}){
  const result={}
  for(const [name,type] of Object.entries(schema)){
    const length=Number(type.match(/\[(\d+)\]/)?.[1])
    if(length)result[name]=Array.from({length},(_,i)=>starts[name]?.[i]??0)
    else result[name]=starts[name]??(type==='bool'?false:type==='thing'?null:0)
  }
  return result
}

const state={duel:component(duel)}
const seat={player,pilot:component(pilot)}
things.push(state,seat)
// Drawing a larger texture and shrinking it again can make a tap last long enough to open help.
const glass=arena.textures.glass.source
glass.width=canvas.width
glass.height=canvas.height
let start
let stopped=false
function fault(error){
  stopped=true
  document.querySelector('#fault').textContent=String(error?.message||error).slice(0,240)
  console.error(error)
}
function tick(){
  if(stopped)return
  try {
    const now=(performance.now()-start)/1000
    const dt=Math.max(0,now-clock.now)
    clock.now=now
    arrival.step()
    arena.step(dt)
    duel.step(state)
  }catch(error){fault(error)}
}
function animate(){
  if(stopped)return
  tick()
  try {emit('frame',clock.now)}
  catch(error){fault(error);return}
  requestAnimationFrame(animate)
}
globalThis.soloStatus=()=>{
  const {phase,turn,side,hp,track,cut,angle,power,round,levelKey,used}=state.duel
  const {kit,garage,mapPick,ammo,pressure}=seat.pilot
  return {phase,turn,side,hp,track,cut,angle,power,round,levelKey,used,kit,garage,mapPick,ammo,pressure,down:input.down,...stats,
    ready:stats.draws>0,fault:document.querySelector('#fault').textContent}
}
duel.step(state)
emit('gpu')
// Decoding the paintings can block the guest in the middle of its first tap.
const deadline=performance.now()+12000
function openGarage(){
  if(!stats.requested||skyVersion<stats.requested){
    if(performance.now()>deadline)return fault(Error('Could not decode the map artwork'))
    return requestAnimationFrame(openGarage)
  }
  start=performance.now()
  bindInput(tick)
  animate()
}
openGarage()
