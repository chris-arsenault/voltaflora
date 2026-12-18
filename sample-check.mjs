import {execFileSync} from 'node:child_process'
import {banks,asset,installBank} from './dist/sample-banks.js'
import {make,types} from './dist/modules.js'
import {blankRack,prepare} from './dist/documents.js'
import {readDocument,describe} from './dist/recipe.js'
import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
let total=0,peak=0
for(const [key,bank] of Object.entries(banks)){
 const rate=bank.group==='Keys'?32000:44100
 const data=execFileSync('ffmpeg',['-v','error','-i',fileURLToPath(new URL('./dist/audio/'+key+'-1.mp3',import.meta.url)),'-ar',String(rate),'-ac','1','-f','f32le','-'],{maxBuffer:128e6})
 const left=new Float32Array(data.buffer,data.byteOffset,data.length/4)
 installBank(key,{left,right:left,rate})
 const n=make('sampler'),d=types.sampler
 n.sample={bank:key,name:bank.name,version:1}
 const g=blankRack();g.nodes.push(n)
 const saved=readDocument(describe(g,'patch'))
 assert.deepEqual(prepare(blankRack(),saved).g.nodes.find(x=>x.t==='sampler').sample,n.sample)
 const p=Object.fromEntries(Object.entries(d.params).map(([k,v])=>[k,v[2]]))
 const cells=table=>Object.fromEntries(Object.keys(table).map(k=>[k,{v:0}]))
 const r=cells(d.inputs),o=cells(d.outputs),s={}
 const play=d.prepare({n,p,r,o,s,sr:48000,host:{}})
 r.Trigger.contract={domain:"trigger"};r.Rate.v=1;r.Gate.v=1;r.Select.contract={domain:'integer'}
 for(const [i,z] of bank.zones.entries()){
   const buf=asset(key,i)
   assert(Math.abs(buf.left.length-z.duration*rate)<2,key)
   r.Pitch.v=z.root;r.Velocity.v=.85;r.Select.v=i
   r.Trigger.v=0;play()
   r.Trigger.v=1
   let sum=0
   for(let j=0;j<9000;j++){
     play()
     const x=o.Mono.v
     assert(Number.isFinite(x),key)
     peak=Math.max(peak,Math.abs(x));sum+=x*x
   }
   assert(sum>.00001,key+" silent "+i)
   total++
 }
 if(bank.group==='Keys'){
   delete r.Select.contract
   p.Blend=1;p.Crossfade=12;p.Mode=2
   for(let key=21;key<=108;key+=3)for(const vel of [.2,.68,1]){
     r.Pitch.v=key;r.Velocity.v=vel;r.Trigger.v=0;play();r.Trigger.v=1;play()
     const z=bank.zones[s.zone]
     assert(z.lo<=key&&key<=z.hi)
     assert.equal(z.layer,Math.round(vel*(bank.layers-1)))
     assert(Number.isFinite(o.Stereo.l))
   }
 }
}
console.log('Passed',total,'recorded zones in',Object.keys(banks).length,'banks. Peak',peak)
