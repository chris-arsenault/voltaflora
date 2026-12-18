import {banks} from './banks.js'
export {banks}
const cache=new Map(),pending=new Map(),sent=new Set()
let selection=0,activeKeys=new Set()
export function releaseUnused(keep){
 for(const key of cache.keys())if(!keep.includes(key)&&!previews.has(key)){
   cache.delete(key);sent.delete(key)
 }
}
export function installBank(key,data){
 const zones=banks[key].zones.map(z=>{
   const i=Math.round(z.start*data.rate),j=i+Math.floor(z.duration*data.rate)
   return {left:data.left.subarray(i,j),right:data.right.subarray(i,j),rate:data.rate}
 })
 cache.set(key,{data,zones})
}
export function asset(key,i){return cache.get(key)?.zones[i]}
export function ready(key){return cache.has(key)}
async function load(key,work){
 if(typeof key!=='string'||!Object.hasOwn(banks,key))throw Error('Unknown instrument')
 if(!ready(key)){
   if(!pending.has(key))pending.set(key,(async()=>{
     const response=await fetch('./audio/'+key+'-1.mp3',{cache:'force-cache'})
     if(!response.ok)throw Error('Could not load '+banks[key].name)
     const rate=banks[key].group==='Keys'?32000:44100
     const audio=await new OfflineAudioContext(2,1,rate).decodeAudioData(await response.arrayBuffer())
     const left=audio.getChannelData(0),right=audio.numberOfChannels>1?audio.getChannelData(1):left
     installBank(key,{rate,left,right})
   })().finally(()=>pending.delete(key)))
   await pending.get(key)
 }
 if(work&&!sent.has(key)){
   work.port.postMessage({bank:key,data:cache.get(key).data});sent.add(key)
 }
}
export function loadBanks(g,work){
 const needed=new Set()
 for(const rack of [g,...(g.kit?.pads||[]).map(p=>p.patch),g.kit?.bus]){
   for(const n of rack?.nodes||[])if(n.sample?.bank){
     needed.add(n.sample.bank)
     if(n.sample.bank==='grand')needed.add('release')
   }
 }
 activeKeys=needed;const serial=++selection
 return Promise.all([...needed].map(k=>load(k,work))).then(()=>{
   if(serial!==selection)return
   const keep=[...needed]
   releaseUnused(keep)
   work?.port.postMessage({retainBanks:keep})
 })
}
export function mapping(sample){
 if(sample?.bank){
   if(typeof sample.bank!=='string'||!Object.hasOwn(banks,sample.bank)||sample.version!==1)throw Error('Unknown instrument or bank version')
   return banks[sample.bank]
 }
 if(sample?.zones)return sample
}

// A short preview can share loaded PCM without evicting the active instrument.
const previews=new Map()
export async function previewBanks(g){
 const keys=[...new Set(g.nodes.map(n=>n.sample?.bank).filter(Boolean))]
 if(keys.includes('grand'))keys.push('release')
 for(const k of keys)previews.set(k,(previews.get(k)||0)+1)
 const done=()=>{
   for(const k of keys){
     const count=previews.get(k)-1
     if(count)previews.set(k,count)
     else{previews.delete(k);if(!activeKeys.has(k)){cache.delete(k);sent.delete(k)}}
   }
 }
 try{await Promise.all(keys.map(k=>load(k)));return done}catch(e){done();throw e}
}
