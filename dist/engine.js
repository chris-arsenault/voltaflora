import {groove} from './groove.js'
import {compile} from './plan.js'
export {laneValue} from './plan.js'
import {upgrade,schedule,count,seconds,drumSample} from './rhythm.js'
export class Engine{
 constructor(sr){this.sr=sr;this.pos=[0,0];this.states={};this.step=-1;this.running=false;this.mode=0;this.ticks=0;this.level=0;this.dr=[9,9,9]}
 set(g){
   upgrade(g)
   compile(this,g)
   this.events=schedule(g);this.groove=groove(g)
   this.length=count(g)
   this.delta=1/(seconds(g)*this.sr)
 }
 setKnob(id,k,value){
   const n=this.g.nodes.find(x=>x.id===id)
   if(!n||!Object.hasOwn(n.p,k))return
   n.p[k]=value
   this.setters[id+'.'+k]?.(value)
 }
 render(L,R){
 let g=this.g;if(!g)return
 for(let i=0;i<L.length;i++){
 this.level+=.005*((this.running?g.volume:0)-this.level)
 if(!this.running&&this.level<.0001){L[i]=R[i]=0;continue}
 let m=this.mode,wall=this.pos[m],t=this.phase=this.groove?this.groove.position(wall*this.length)/this.length:wall,st=Math.floor(t*this.events.length)
 this.edit=m||g.clip
 if(this.step!==st){this.step=st;for(let j=0;j<3;j++)if(!m&&(this.events[st]>>j&1))this.dr[j]=0}
 this.performance.tick(m,this.edit,t*this.length,this.sr)
 this.note=this.performance.pitch;this.vel=this.performance.velocity;this.gate=this.performance.gate
 this.l=this.r=0;for(let j=0;j<this.ops.length;j++)this.ops[j]()
 for(let j=0;j<this.commits.length;j++)this.commits[j]()
 let v=0
 for(let j=0;j<3;j++){
   if(!m&&this.dr[j]<.75)v+=drumSample(g.drums[j].sound,this.dr[j])
   this.dr[j]+=1/this.sr
 }
 L[i]=Math.tanh(this.l+v)*this.level;R[i]=Math.tanh(this.r+v)*this.level
 if(this.running)this.pos[m]=(wall+this.delta)%1
 }
 }
}
