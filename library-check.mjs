import {blankRack,prepare,documentOf} from './dist/documents.js'
import {readDocument,describe} from './dist/recipe.js'
import assert from 'node:assert/strict'
let total=0
import {instruments} from './dist/instruments.js'
import {auditionGraph} from './dist/listen.js'
import {bloom} from './dist/sketch.js'
import {ensureKit} from './dist/kit.js'
import {Ensemble} from './dist/ensemble.js'
assert.equal(new Set(instruments.map(p=>p.name)).size,instruments.length)
for(const p of instruments)try{
 const g=p.create(),d=readDocument(describe(g,'patch')),current=bloom()
 ensureKit(current)
 const loaded=prepare(current,documentOf(g,'patch')).g
 assert.deepEqual(loaded.notes,current.notes)
 assert.deepEqual(loaded.drums,current.drums)
 prepare(current,d,null,'A',0)
 const a=auditionGraph(d.patch,p.style)
 const e=new Ensemble(32000);e.set(a);e.running=true
 const l=new Float32Array(64000),r=l.slice()
 e.render(l,r)
 let high=0,sum=0
 for(const channel of [l,r])for(const x of channel){high=Math.max(high,Math.abs(x));sum+=x*x}
 const rms=Math.sqrt(sum/(2*l.length))
 console.log(p.name,high.toFixed(4),rms.toFixed(5))
 assert(rms>.0001&&high<=1)
 total++
}catch(e){console.log('FAIL',p.name,e.message);process.exitCode=1}
console.log('Passed',total)
