// 96 ticks per whole note represents straight and triplet grids exactly.
// Notes use sixteenth-note units. Meter truncates playback, never the document.
export const divisions={'1/4':24,'1/8':12,'1/16':6,'1/32':3,'1/4T':16,'1/8T':8,'1/16T':4,'1/32T':2}
export const lanes=['Kick','Snare','Hat']
export const kit=['Pitch-drop kick','Noise snare','Closed hat','Open hat','Low tom','Handclap','Rim click','Trigger only']
export const count=g=>g.meter?g.meter[0]*16/g.meter[1]:16
export const seconds=g=>count(g)*15/g.bpm
export const beat=g=>16/g.meter[1]
export const ticks=g=>count(g)*6
export function upgrade(g){
 g.meter??=[4,4]
 if(!Array.isArray(g.meter)||g.meter.length!==2||!Number.isInteger(g.meter[0])||g.meter[0]<1||g.meter[0]>16||![2,4,8,16].includes(g.meter[1]))throw Error('Invalid time signature')
 if(!Array.isArray(g.drums)||g.drums.length<3||g.drums.length>32)throw Error('Invalid drum kit')
 for(let i=0;i<g.drums.length;i++){
   const old=g.drums[i]
   if(Number.isInteger(old))g.drums[i]={sound:i,division:'1/16',hits:Array.from({length:16},(_,j)=>j).filter(j=>old>>j&1).map(j=>6*j)}
   const row=g.drums[i]
   if(row.span!=null&&(!Number.isFinite(row.span)||row.span<.25||row.span>2048))throw Error('Invalid loop length')
   if(!Number.isInteger(row.sound)||!kit[row.sound]||!Object.hasOwn(divisions,row.division)||!Array.isArray(row.hits)||!row.hits.every(t=>Number.isInteger(t)&&t>=0&&t<12288))throw Error('Invalid drum lane')
 }
 return g
}
export function schedule(g){
 const events=new Uint8Array(ticks(g))
 g.drums.forEach((row,i)=>{for(const t of row.hits)if(t<events.length)events[t]|=1<<i})
 return events
}
const tau=2*Math.PI
export function drumSample(id,t){
 if(t>=.75||id===7)return 0
 switch(id){
 case 0:return Math.sin(tau*(48*t+2*(1-Math.exp(-45*t))))*Math.exp(-10*t)
 case 1:return (Math.random()-.5)*1.2*Math.exp(-17*t)
 case 2:return (Math.random()-.5)*.65*Math.exp(-55*t)
 case 3:return (Math.random()-.5)*.51*Math.exp(-8*t)
 case 4:return .85*Math.sin(tau*(91*t+1.05*(1-Math.exp(-42*t))))*Math.exp(-8*t)
 case 5:return (Math.random()-.5)*1.2*Math.exp(-31*(t<.036?t%.012:t-.036))
 case 6:return .46*(Math.sin(tau*740*t)+Math.sin(tau*1220*t))*Math.exp(-95*t)
 }
}
