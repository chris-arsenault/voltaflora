import assert from 'node:assert/strict'
import {factory,make,types,validate,order} from './dist/modules.js'
import {Engine,laneValue} from './dist/engine.js'
let g=factory()
validate(g)
assert.throws(()=>validate({...g,wires:[['osc.Out','env.Gate']]}))
assert.throws(()=>validate({...g,wires:[['chaos.X','osc.Pitch']]}))
assert.throws(()=>validate({...g,wires:[...g.wires,['osc.Out','filter.In']]}))
validate({...g,wires:[['osc.Out','filter.CV'],['env.Env','delay.In']]})
assert.equal(laneValue(g.lanes[0][0],.36),.58)
let engine=new Engine(48000)
engine.running=true
function render(){
 const l=new Float32Array(48000),r=new Float32Array(48000)
 engine.render(l,r)
 for(let a of [l,r]){
 assert(a.every(x=>Number.isFinite(x)&&Math.abs(x)<=1))
 assert(a.some(x=>Math.abs(x)>.02))
 }
 return l
}
engine.set(g)
let base=render(),pos=engine.pos[0]
engine.mode=1
let notes=JSON.stringify(g.notes[0])
assert.notDeepEqual(render(),base)
assert.equal(engine.pos[0],pos)
assert.equal(JSON.stringify(g.notes[0]),notes)
engine.mode=0
g.lanes[0][0].on=true
engine.set(JSON.parse(JSON.stringify(g)))
render()
for(let k in types)if(!g.nodes.some(n=>n.t===k))g.nodes.push(make(k))
g.wires.push(['filter.High','osc.FM'])
assert.equal(order(g).length,g.nodes.length)
engine.set(g)
render()
console.log('Passed socket compatibility, editor isolation, transport position, envelope, automation, bounded feedback and all '+g.nodes.length+' module render checks.')

import {pollen,ports} from './dist/modules.js'
import {response,register} from './dist/bindings.js'
import {Performance} from './dist/expression.js'
const patch=JSON.parse(JSON.stringify(pollen()))
const bus={}
const perf=new Performance(patch,bus)
const value=name=>bus['note.'+name].v
perf.tick(0,true,0,48000)
assert.equal(value('Trigger'),1)
assert.equal(value('Velocity'),.45)
assert.equal(value('Pitch'),36)
assert.equal(value('Slur'),1)
perf.tick(0,true,1.99,48000)
assert.equal(value('Gate'),1)
perf.tick(0,true,2,48000)
assert.equal(value('Accent'),1)
assert.equal(value('Velocity'),.9)
assert.equal(value('Gate'),1)
assert.equal(value('Pitch'),43)
perf.tick(0,true,3.99,48000)
assert.equal(value('Gate'),0)
perf.tick(0,true,4.5,48000)
assert.equal(value('Staccato'),1)
assert.equal(value('Gate'),1)
perf.tick(0,true,5,48000)
assert.equal(value('Gate'),0)
perf.tick(1,true,0,48000)
assert.equal(value('Slur'),0)
assert.equal(value('Velocity'),patch.notes[1][0][3])
assert.equal(response(60,'pitch',{center:48,span:24,curve:1}),.5)
assert.equal(response(36,'pitch',{center:48,span:24,curve:1}),-.5)
assert.equal(response(.5,'velocity',{low:.25,high:.75,curve:2}),.25)
assert.throws(()=>register({bad:{inputs:{A:['bogus']},outputs:{},params:{},prepare(){}}}))
assert.throws(()=>validate({...patch,generator:{pitch:'eu.Pulse'}}))
assert.throws(()=>validate({...patch,wires:[['note.Velocity','terrain.Pitch']]}))
assert.throws(()=>validate({...patch,mods:[{src:'note.Velocity',dest:'filter.Cutoff',depth:.5,curve:1,low:.5,high:.5}]}))
for(const src of ['Pitch','Velocity','Accent','Slur','Staccato']){
 for(const dest in ports(patch,'params'))validate({...patch,mods:[{src:'note.'+src,dest,depth:-.4,curve:.5}]})
}
engine=new Engine(48000)
engine.set(patch)
engine.running=true
let a=new Float32Array(128)
engine.render(a,a)
assert.equal(engine.effective['terrain.Relief'],patch.nodes[4].p.Relief+.48*.45**2)
assert.equal(engine.states.env.c,1)
engine.setKnob('out','Level',.23)
assert.equal(engine.effective['out.Level'],.23)
const before=engine.effective['terrain.Radius']
engine.mode=1
engine.render(a,a)
assert.ok(engine.effective['terrain.Radius']<before)
engine.mode=0
render()
const clone=new Engine(44100)
clone.set(patch)
clone.running=true
const buffer=new Float32Array(128)
for(let i=0;i<800;i++){
 clone.render(buffer,buffer)
 assert(buffer.every(Number.isFinite))
}
console.log('Passed expression timing, range and polarity mappings, all knob targets, terrain DSP, parameter updates and 44.1/48 kHz render checks.')
let Rack,report
globalThis.sampleRate=48000
globalThis.AudioWorkletProcessor=class{port={postMessage:data=>report=structuredClone(data)}}
globalThis.registerProcessor=(name,ctor)=>Rack=ctor
await import('./dist/processor.js')
const rack=new Rack()
const send=data=>rack.port.onmessage({data:structuredClone(data)})
send({g:patch})
send({mode:0,run:true})
send({knob:['out','Level',.4]})
const stereo=[[new Float32Array(128),new Float32Array(128)]]
for(let j=0;j<16;j++)assert(rack.process([],stereo))
assert.equal(report[1]['note.Slur'],1)
assert.equal(report[3]['out.Level'],.4)
const resume=report[0]
send({mode:1,run:true})
for(let j=0;j<16;j++)rack.process([],stereo)
assert.equal(report[1]['note.Slur'],0)
assert.equal(rack.engine.pos[0],resume)
send({mode:0,run:true})
assert.equal(rack.engine.pos[0],resume)
console.log('Passed worklet messaging, expression observations and scratchpad resume.')

import {upgrade,seconds,count,divisions,ticks,schedule,drumSample} from './dist/rhythm.js'
const rhythm=upgrade({...factory(),bpm:120,drums:[32769,0,0]})
assert.deepEqual(rhythm.drums[0].hits,[0,90])
for(const [meter,steps,duration] of [[[4,4],16,2],[[3,4],12,1.5],[[7,8],14,1.75],[[6,8],12,1.5],[[5,16],5,.625],[[16,2],128,16]]){
 rhythm.meter=meter
 assert.equal(count(rhythm),steps)
 assert.equal(seconds(rhythm),duration)
 assert.equal(ticks(rhythm),6*steps)
 for(const [key,space] of Object.entries(divisions)){
   const row=rhythm.drums[1]
   row.division=key
   row.hits=Array.from({length:Math.ceil(ticks(rhythm)/space)},(_,i)=>space*i)
   assert.equal(schedule(rhythm).filter(x=>x&2).length,row.hits.length)
 }
}
rhythm.meter=[7,8]
assert.equal(schedule(rhythm).length,84)
assert.equal(schedule(rhythm).filter(x=>x&1).length,1)
rhythm.meter=[4,4]
assert.equal(schedule(rhythm)[90]&1,1)
const drums=upgrade({...factory(),generator:{},nodes:[make('clip')],wires:[],mods:[],lanes:[[],[]],bpm:120,meter:[7,8],drums:[0,0,0]})
drums.drums[0]={hits:[0,8,16,24,32,40,48,56,64,72,80],sound:7,division:'1/8T'}
const seq=new Engine(48000)
seq.set(drums);seq.running=true
let edges=[],prior=0,one=new Float32Array(1)
for(let i=0;i<84005;i++){
 seq.render(one,one)
 assert.equal(one[0],0)
 const v=seq.signals['clip.Kick'].v
 if(v&&!prior)edges.push(i)
 prior=v
}
assert.equal(edges.length,12)
edges.forEach((v,i)=>assert.ok(Math.abs(v-Math.min(i*8000,84000))<=1))
for(let j=0;j<7;j++)assert.ok(Array.from({length:200},(_,i)=>drumSample(j,i/48000)).some(x=>Math.abs(x)>.01))
console.log('Passed meter, division, legacy patch, trigger-only, seven drum sounds and sample timing tests.')

{
 const {Ensemble,preset,allocate}=await import('./dist/ensemble.js')
 const {randomize}=await import('./dist/studio.js')
 const song=preset(),cfg={...song.settings,voices:2}
 const phrase=[[0,60,8,.8],[1,64,8,.3],[2,67,3,.7]]
 assert.equal(allocate(phrase,cfg)[0][0][2],2)
 assert.equal(allocate(phrase,{...cfg,steal:'Quietest'})[1][0][2],1)
 assert.equal(phrase[0][2],8)
 assert.equal(allocate([[0,60,2,.8,{slur:true}],[2,62,3,.5]],cfg)[0].length,2)
 song.lanes=[.2,.8].map(x=>[{dest:'out.Level',on:true,shape:'Linear',points:[[0,x],[1,x]]}])
 const e=new Ensemble(48000)
 e.set(song);e.running=true
 function block(n){
   const l=new Float32Array(n),r=l.slice()
   e.render(l,r)
   assert(l.every(Number.isFinite)&&r.every(Number.isFinite))
   assert(l.some(x=>Math.abs(x)>.00001))
   return l.some((x,i)=>x!==r[i])
 }
 block(18000)
 const voices=e.parts[0].stacks
 assert.deepEqual(voices.filter(v=>v.performance.bus.Gate.v).map(v=>v.performance.bus.Pitch.v),[36,43,51])
 assert.equal(voices[0].effective['out.Level'],.2)
 assert(e.parts[0].peak>0)
 const old=voices[0].networks.mycelium.phases[4]
 e.disturb('mycelium',4)
 assert.notEqual(voices[0].networks.mycelium.phases[4],old)
 const pos=e.pos[0]
 e.mode=1;block(512)
 assert.equal(e.pos[0],pos)
 assert.equal(voices[0].effective['out.Level'],.8)
 Object.assign(song,preset('complex'))
 song.settings.unison=2
 song.locks=['complex.Index']
 const index=song.nodes[0].p.Index
 randomize(song,10,()=>.9)
 assert.equal(song.nodes[0].p.Index,index)
 e.mode=0;e.set(structuredClone(song))
 assert.equal(e.parts[0].stacks.length,8)
 assert(block(2048))

 console.log('Passed v4 allocation, scratch automation isolation, rack switching, network, unison and mutation tests.')
}

{
 const {Ensemble,preset}=await import('./dist/ensemble.js')
 const {migrateRoutes}=await import('./dist/migration.js')
 const patch=preset('prism')
 const sample=(g,mode=0,length=128)=>{
   const e=new Ensemble(48000)
   e.set(structuredClone(g));e.mode=mode;e.running=true
   e.render(new Float32Array(length),new Float32Array(length))
   return e.parts[0].stacks
 }
 const chord=sample(patch).slice(0,3)
 assert.equal(chord.filter(v=>v.states.complex).length,1)
 assert.equal(new Set(chord.map(v=>v.signals['complex.Raw'])).size,1)
 assert.equal(new Set(chord.map(v=>v.effective['filter.Cutoff'])).size,3)
 assert.equal(new Set(chord.map(v=>v.signals['complex.Raw'].v)).size,1)
 patch.wires.push(['note.Pitch','complex.Pitch'])
 assert.equal(new Set(sample(patch).slice(0,3).map(v=>v.states.complex.b)).size,3)
 patch.wires=patch.wires.filter(([src])=>src!=='note.Gate')
 for(const mode of [0,1])assert.equal(sample(patch,mode)[0].signals['mseg.Env'].v,0)
 patch.wires.push(['note.Trigger','mseg.Gate'])
 assert(sample(patch,0,48)[0].signals['mseg.Env'].v>0)
 const legacy=factory()
 legacy.clip=true
 const env=legacy.nodes.find(n=>n.t==='env')
 delete env.p.Gain;env.follow=env.velocityGain=true
 legacy.nodes.find(n=>n.t==='osc').follow=true
 legacy.nodes.push({...make('lfo'),retrigger:true})
 legacy.wires=legacy.wires.filter(([src])=>!src.startsWith('note.'))
 legacy.wires.push(['eu.Pulse','env.Gate'],['quant.Pitch','osc.Pitch'],['eu.Gate','lfo.Reset'])
 migrateRoutes(legacy);validate(legacy)
 const v=sample(legacy)[0]
 assert.equal(v.states.env.c,.8)
 assert(legacy.wires.some(([s,t])=>s==='note.Trigger'&&t==='lfo.Sync'))
 assert(legacy.wires.some(([s,t])=>s==='eu.Pulse'&&t==='gateselect.Gen'))
 legacy.wires=legacy.wires.filter(([s])=>!s.startsWith('note.'))
 legacy.mods=[]
 const snapshot=structuredClone(legacy)
 migrateRoutes(legacy)
 assert.deepEqual(legacy,snapshot)
 assert.equal(sample(legacy)[0].signals['env.Env'].v,0)
 const lfo=preset()
 const phaseAfterNote=()=>{
   const e=new Ensemble(48000);e.set(lfo);e.running=true
   const state=e.parts[0].stacks[0].states.lfo
   state.a=.6
   e.render(new Float32Array(1),new Float32Array(1))
   return state.a
 }
 assert(phaseAfterNote()>.6)
 lfo.wires.push(['note.Trigger','lfo.Reset'])
 assert(phaseAfterNote()<.001)
 console.log('Passed fixed oscillator chord with three cutoff values, explicit gate and reset, and legacy routing migration.')
}

{
 const {resolve}=await import('./dist/voices.js')
 const {Ensemble,preset,laneCount}=await import('./dist/ensemble.js')
 const graph=preset('confluence')
 const run=(patch,frames=1800,mode=0)=>{
   const engine=new Ensemble(48000)
   engine.set(structuredClone(patch))
   engine.running=true;engine.mode=mode
   const l=new Float32Array(frames),r=l.slice()
   engine.render(l,r)
   assert(l.every(Number.isFinite)&&r.every(Number.isFinite))
   return {part:engine.parts[0],l,r}
 }
 const {part,l}=run(graph)
 assert(l.some(v=>Math.abs(v)>.01))
 assert.equal(laneCount(graph,0),3)
 const voices=part.stacks,first=voices[0]
 for(const key of ['lfo','voicereduce','voicesum','delay','fold','out'])assert.equal(voices.filter(v=>v.states[key]).length,1)
 for(const key of ['complex','filter','vca','mseg'])assert.equal(voices.filter(v=>v.states[key]).length,3)
 assert(voices.every(v=>v.signals['lfo.Out']===first.signals['lfo.Out']))
 assert(voices.every(v=>v.states.complex.copies.filter(Boolean).length===2))
 assert.equal(first.signals['voicereduce.Out'].v,.79)
 assert.equal(first.signals['voicesum.Out'].v,voices.reduce((a,v)=>a+v.signals['vca.Out'].v,0)/Math.sqrt(3))
 const lone=structuredClone(graph)
 lone.nodes[0].local.count=1
 assert.notDeepEqual(run(lone).l,l)
 const six=structuredClone(graph)
 six.settings.unison=2
 assert.equal(run(six).part.family.size,6)
 assert.equal(run(six,512,1).part.family.size,laneCount(six,1))
 const test=structuredClone(graph)
 test.nodes.push(make('voiceselect'),make('gatereduce'))
 test.wires.push(['note.Pitch','voiceselect.In'],['note.Gate','gatereduce.In'])
 const read=k=>run(test,32).part.stacks[0].signals[k+'.Out'].v
 assert.equal(read('voiceselect'),51)
 test.nodes.at(-2).method=1
 assert.equal(read('voiceselect'),36)
 test.nodes.at(-2).domain='velocity'
 assert.throws(()=>validate(test),/Incompatible/)
 test.wires.at(-2)[0]='note.Velocity'
 assert.equal(read('voiceselect'),.68)
 test.nodes.at(-2).method=4;test.nodes.at(-2).index=2
 assert.equal(read('voiceselect'),.53)
 test.nodes.at(-1).method=2;test.nodes.at(-1).index=3
 assert.equal(read('gatereduce'),1)
 test.notes[0][0][0]=1
 assert.equal(read('gatereduce'),0)
 test.nodes[6].method=0
 assert.equal(read('voicereduce'),(.53+.79)/2)
 test.nodes[6].all=true
 assert.equal(read('voicereduce'),(.53+.79)/3)
 // A polyphonic depth source reopens the voice domain after the first mix.
 const branch=structuredClone(graph)
 branch.mods.push({src:'lfo.Out',via:'note.Velocity',dest:'fold.Mix',curve:1,depth:.1})
 assert(resolve(branch).has('delay'))
 branch.nodes.push(make('voicesum','voicesum_aaaaaaaa'))
 branch.wires=branch.wires.filter(e=>e[1]!=='delay.In')
 branch.wires.push(['fold.Out','voicesum_aaaaaaaa.In'],['voicesum_aaaaaaaa.Out','delay.In'])
 assert(!resolve(branch).has('delay'))
 const dual=run(branch).part.stacks
 assert.equal(dual.filter(v=>v.states.fold).length,3)
 assert.equal(dual.filter(v=>v.states.delay).length,1)
 branch.nodes.find(n=>n.id==='fold').scope='shared'
 assert.throws(()=>validate(branch),/needs a shared signal/)
 const cycle=preset('complex')
 cycle.nodes.push(make('mix'),make('delay'))
 cycle.wires.push(['mix.Out','delay.In'],['delay.Out','mix.A'],['complex.Out','mix.B'])
 assert(resolve(cycle).has('delay'))
 const shared=preset('prism')
 shared.nodes[0].scope='voice'
 assert.equal(run(shared).part.stacks.filter(v=>v.states.complex).length,4)
 shared.nodes[0].scope='shared'
 assert.equal(run(shared).part.stacks.filter(v=>v.states.complex).length,1)
 const network=preset()
 network.wires=network.wires.filter(e=>e[1]!=='mycelium.Pitch')
 network.mods=network.mods.filter(m=>m.dest!=='mycelium.Focus')
 const group=run(network).part.stacks
 assert.equal(group.filter(v=>v.networks.mycelium).length,1)
 assert.equal(new Set(group.map(v=>v.signals['mycelium.Out'])).size,1)
 console.log('Passed scope inference, depth, feedback, typed selection, gate and CV reduction, two summation boundaries, independent unison and shared Mycelium.')
}

{
 const {generate,drumEvents,identity,duplicate,combineTies,unit}=await import('./dist/music.js')
 const {midi,readMidi}=await import('./dist/midi.js')
 const {Ensemble,preset}=await import('./dist/ensemble.js')
 const options={step:'1/8T',voices:3,density:100,seed:292}
 const ns=generate(options,0,28,14)
 assert.deepEqual(ns,generate(options,0,28,14))
 assert.equal(ns.length,63)
 assert.equal(ns[3][0]*unit,320)
 const song=preset('confluence')
 song.meter=[7,8];song.bars=2;song.notes[0]=identity(ns)
 const serial=notes=>notes.map(n=>n.slice(0,3)).sort()
 assert.deepEqual(serial(readMidi(midi(song).buffer)),serial(ns))
 assert.throws(()=>readMidi(new ArrayBuffer(4)))
 const pair=identity([[0,48,1,.5],[1,48,2,.6]])
 Object.assign(pair[0][4],{tie:true,to:pair[1][4].id})
 const copy=duplicate(pair,2)
 assert.notEqual(copy[0][4].to,pair[0][4].to)
 assert.equal(combineTies(copy)[0][2],3)
 const row={hits:[0],division:'1/16',span:3,steps:{0:{repeat:2,vel:.3,pitch:57}},sound:0,target:'main'}
 song.drums[0]=row
 assert.deepEqual(drumEvents(row,song).map(x=>x.start),[0,.5,3,3.5,6,6.5,9,9.5,12,12.5])
 const routedEngine=new Ensemble(24000);routedEngine.set(song)
 assert.equal(routedEngine.parts[0].pads.length,1)
 assert.equal(song.notes[0].length,ns.length)
 song.drums[0].muted=true
 song.notes[0]=[[14,48,4,.8,{pressure:0,pressureEnd:1}],[14,60,4,.5]]
 song.nodes.push(...['excite','mycelium','voicecount','triggermerge','collect','stereo','stereosum','split','busclock'].map(t=>make(t)))
 song.wires.push(['vca.Out','excite.In'],['excite.Out','mycelium.Voices'],['note.Gate','voicecount.In'],['note.Trigger','triggermerge.In'],['note.Pitch','collect.In'],['vca.Out','stereo.L'],['stereo.Pair','stereosum.In'],['stereosum.Out','split.In'])

 const e=new Ensemble(24000)
 e.set(song);e.running=true;e.bar=1
 const L=new Float32Array(24),R=L.slice()
 e.render(L,R)
 const [a,b]=e.parts[0].stacks, sig=a.signals
 assert.equal(sig['triggermerge.Out'].v,1)
 assert.equal(sig['voicecount.Out'].v,2)
 assert.equal(sig['collect.Out'].data[1],60)
 assert.equal(sig['excite.Out'].v,song.settings.voices) // The excitation bank retains silent and releasing lanes.
 assert.equal(sig['excite.Out'],b.signals['excite.Out'])
 assert.equal(b.states.mycelium,undefined)
 assert.equal(sig['busclock.Ramp'],b.signals['busclock.Ramp'])
 for(let i=0;i<200;i++)e.render(L,R)
 assert(L.every(Number.isFinite)&&L.some(Boolean))
 assert.equal(sig['split.R'].v,0)
 assert(sig['note.Pressure'].v>.3&&sig['note.Pressure'].v<.5)
 assert.throws(()=>validate({...song,wires:[['excite.Out','filter.In']]}))
 const gen=factory()
 gen.chord=[0,0];gen.generators=[null,{gate:'eu.Gate'}]
 const genEngine=new Ensemble(24000);genEngine.set(gen)
 const other=genEngine.parts[0].stacks[1]
 assert.equal(other.performance.gateTap,other.signals['eu.Gate'])
 const state=rack.engine.parts[0].stacks[0].states
 const position=rack.engine.index
 send({mode:1,run:true});rack.process([],stereo)
 assert.notEqual(rack.scratch.parts[0].stacks[0].states,state)
 send({mode:0,run:true})
 assert.equal(rack.engine.index,position)
 assert.equal(rack.engine.parts[0].stacks[0].states,state)
 console.log('Passed v7 phrase, MIDI, notation, drum cycles, mixer, typed reductions, generation and scratch isolation.')
}
{
 const {allocate,defaults}=await import('./dist/ensemble.js')
 const notes=[[0,52,5,.9],[0,60,12,.8,{staccato:true,gate:.1}],[6,65,1,1]]
 const plan=allocate(notes,{...defaults,voices:2})
 assert.equal(plan[1][1][1],65)
 assert(Math.abs(plan[1][0][2]*plan[1][0][4].gate-1.2)<1e-8)
 assert.equal(notes[1][2],12)
}

{
 const {Ensemble,preset}=await import('./dist/ensemble.js')
 const {Publisher,apply}=await import('./dist/updates.js')
 const {layout}=await import('./dist/graph.js')
 const {contract,compatible}=await import('./dist/bindings.js')
 const block=(e,n=128)=>{
   const l=new Float32Array(n),r=l.slice()
   e.render(l,r);assert(l.every(Number.isFinite)&&r.every(Number.isFinite));return l
 }
 const init=g=>{const e=new Ensemble(48000);e.set(structuredClone(g));e.running=true;return e}
 const drum=preset('confluence')
 drum.nodes=[];drum.wires=[];drum.mods=[];drum.drums[0].hits=[0]
 const x=init(drum),y=init(drum)
 block(x,1000);block(y,1000)
 const playing=x.kit[0],plan=x.parts[0].program
 x.set(structuredClone(drum))
 assert.equal(playing,x.kit[0]);assert.equal(plan,x.parts[0].program)
 const after=block(x)
 assert(after.some(Boolean));assert.deepEqual(after,block(y))
 const g=preset('confluence')
 const pub=new Publisher(),messages=[]
 let e
 const work={port:{postMessage(msg){
   messages.push(msg)
   const m=structuredClone(msg)
   if(m.g)e=init(m.g)
   else if(m.changes)apply(e,m.changes)
   else e.setKnob(...m.knob)
 }}}
 const send=()=>pub.send(work,g)
 send();block(e)
 let p=e.parts[0],h=p.stacks[0]
 g.nodes.reverse();g.label='Another label';send()
 assert.equal(messages.length,1)
 g.mods[0].depth=.55;send()
 assert.equal(messages.at(-1).changes[0][1],'depth')
 const lfo=g.nodes.find(n=>n.t==='lfo');lfo.curve[0]=.13;send()
 assert.equal(h.g.nodes.find(n=>n.id==='lfo').curve[0],.13)
 assert.equal(p.bound.mods[0].depth,.55)
 const serial=p.events.pool[0].serial
 g.notes[0].push([9,71,2,.3]);send();block(e)
 assert.equal(p.events.pool[0].serial,serial)
 g.nodes.find(n=>n.t==='out').p.Level=.25;send()
 assert.equal(h.effective['out.Level'],.25)
 assert.equal(e.parts[0],p)
 g.lanes[0]=[{dest:'out.Level',on:true,shape:'Linear',points:[[0,.5],[1,.5]]}]
 send();block(e)
 p=e.parts[0]
 g.lanes[0][0].points[0][1]=.1;send();block(e)
 assert.equal(p,e.parts[0]);assert(p.stacks[0].effective['out.Level']<.11)
 const f=factory();f.settings={...g.settings,voices:3}
 f.nodes.push(make('event'))
 f.wires.push(['eu.Gate','event.On'],['quant.Pitch','event.Pitch'])
 f.generator.event='event.Event'
 f.drums=[{division:'1/16',hits:[0],sound:0,pitch:71,target:'main'},0,0]
 const gen=init(f);block(gen,32)
 const part=gen.parts[0],held=part.events.pool.filter(v=>v.state==='held')
 assert.equal(part.track.clip,false)
 assert(held.some(v=>v.source==='pad'&&v.pitch===71))
 assert(held.some(v=>v.source==='generator'))
 assert.equal(part.track.notes[0].length,f.notes[0].length)
 const fb=preset('complex')
 fb.nodes=['mix','fold','out'].map(t=>make(t));fb.mods=[]
 fb.wires=[['note.Gate','mix.A'],['fold.Out','mix.B'],['mix.Out','fold.In'],['fold.Out','out.In']]
 const original=block(init(fb))
 fb.nodes.reverse();fb.wires.reverse()
 assert.deepEqual(block(init(fb)),original)
 assert.equal(layout(fb).delayed.length,1)
 fb.nodes.push(make('unitdelay'))
 fb.wires=fb.wires.filter(w=>w[1]!=='mix.B')
 fb.wires.push(['fold.Out','unitdelay.In'],['unitdelay.Out','mix.B'])
 assert.deepEqual(layout(fb).delayed,[['fold.Out','unitdelay.In']])
 assert(block(init(fb)).some(Boolean))
 assert.equal(contract('spectrum','shared',48000).binHz,187.5)
 assert(!compatible(contract('buffer','shared',48000,{size:512}),['buffer'],types.spectrum.requires.Frame))
 const notes=preset('confluence')
 notes.notes[0]=[[0,61,.05,.9,{id:'a'}],[0,61,.3,.5,{id:'b'}],[.1,62,.1,.6,{id:'c'}]]
 notes.settings.voices=2
 const active=init(notes)
 block(active,512)
 assert.deepEqual(active.parts[0].events.pool.map(v=>v.state),['release','held'])
 block(active,256)
 assert.deepEqual(active.parts[0].events.pool.map(v=>v.id),['c','b'])
 console.log('Passed v8 incremental edits, continuous drums, generator + pad, feedback, modulation, frame formats and note identity.')
}
{
 const {Ensemble,preset}=await import('./dist/ensemble.js')
 const setup=g=>{const e=new Ensemble(48000);e.set(g);e.running=true;return e}
 const run=(e,n)=>e.render(new Float32Array(n),new Float32Array(n))
 const f=factory()
 f.nodes.push(make('event'),make('eventmap'))
 f.wires.push(['eu.Gate','event.On'],['quant.Pitch','event.Pitch'],['event.Event','eventmap.In'])
 f.generator.event='eventmap.Event'
 f.nodes.at(-1).p.Transpose=2/3
 const e=setup(f);run(e,12)
 const h=e.parts[0].stacks[0]
 assert.equal(h.performance.bus.Pitch.v,h.signals['event.Event'].pitch+12)
 assert.equal(h.performance.bus.Gate.v,1)
 assert.equal(h.signals['note.Gate'].contract.cardinality,'voice')
 const g=preset('confluence')
 g.settings.sleep=true
 g.notes[0]=[[0,48,.05,.8],[1,51,2,.6]]
 g.wires=[];g.mods=[];g.nodes=[make('osc'),make('out')]
 g.wires.push(['note.Pitch','osc.Pitch'],['osc.Out','out.In'],['note.Gate','out.Gain'])
 const a=setup(g)
 run(a,1500)
 const first=a.parts[0].stacks[0],before=first.states.osc.a
 assert(first.idle);run(a,64);assert.equal(first.states.osc.a,before)
 run(a,5500);assert(!first.idle);assert.notEqual(first.states.osc.a,before)
 const legato=preset('confluence')
 legato.notes[0]=[[0,48,.25,1,{id:'a',slur:true,to:'c'}],[.25,36,1,.8,{id:'b'}],[.25,51,1,.7,{id:'c'}]]
 const connected=setup(legato)
 run(connected,1800)
 assert.equal(connected.parts[0].events.pool[0].id,'c')
 assert.equal(connected.parts[0].events.pool[0].attack,false)
 console.log('Passed note transformation, idle suspension, wakeup and simultaneous slur ownership.')
}
{
 const {bloom,sketch,verify,addChannel,addSend,removeChannel,mixer,strips,sends}=await import('./dist/sketch.js')
 const {Ensemble,preset}=await import('./dist/ensemble.js')
 const {resolve}=await import('./dist/voices.js')
 const {Publisher,apply}=await import('./dist/updates.js')
 const g=bloom(),e=new Ensemble(48000)
 const render=(n=128)=>{const l=new Float32Array(n),r=l.slice();e.render(l,r);assert(l.every(Number.isFinite)&&r.every(Number.isFinite));return [l,r]}
 const pub=new Publisher()
 let messages=0
 const work={port:{postMessage(msg){
   messages++;const d=structuredClone(msg);if(d.g)e.set(d.g);else if(d.changes)apply(e,d.changes);else e.setKnob(...d.knob)
 }}}
 const send=()=>{verify(g);pub.send(work,g)}
 send();e.running=true
 assert(render()[0].some(Boolean))
 assert(!resolve(g).has('summer'));assert(!resolve(g).has(g.nodes.find(n=>n.t==='sendin').id))
 const plans=e.parts[0].program
 g.nodes[0].mini=true;send()
 assert.equal(messages,1);assert.equal(e.parts[0].program,plans)
 strips(g).p.MainPan=1;mixer(g).p.AVol=0;send()
 const [l,r]=render();assert(!l.some(Boolean)&&r.some(Boolean))
 strips(g).p.MainVol=0;send();assert(!render()[1].some(Boolean))
 for(let i=0;i<2;i++){addSend(g);send();render()}
 assert.throws(()=>addSend(g));assert.equal(sends(g).length,3)
 const aux=addChannel(g,undefined,'vca.Out')
 g.lanes[0].push({dest:'summer.'+aux+'Vol',points:[[0,.6],[1,.6]],on:true,shape:'Linear'})
 g.nodes.push(make('lfo'))
 g.mods.push({src:'lfo.Out',dest:'summer.'+aux+'Pan',curve:1,depth:.5})
 send();assert(render()[0].some(Boolean))
 assert.equal(e.parts[0].stacks[0].effective['summer.'+aux+'Vol'],.6)
 assert.throws(()=>validate({...g,mods:[{src:'note.Velocity',dest:'strips.MainPan',curve:1,depth:.5}]}))
 for(const k of [aux,'B','A','C']){removeChannel(g,k);send();render()}
 assert(!render()[0].some(Boolean));assert.equal(g.lanes[0].length,0)
 assert.deepEqual(sends(g),[])
 const other=sketch(preset('confluence'))
 verify(other);e.set(other);assert(render()[1].some(Boolean))
 strips(other).p.MainVol=0;e.set(other);assert(!render()[1].some(Boolean))
 console.log('Passed single-sketch graph, fixed speaker path, voice folding, channel control, modulation, send limit and removal.')
}

{
 const {faderSpec,faderLabel,faderPosition,actual}=await import('./dist/values.js')
 const {busTypes}=await import('./dist/summer.js')
 const close=(a,b)=>assert(Math.abs(a-b)<1e-9,a+' != '+b)
 assert.equal(faderLabel(0),'−∞ dB')
 assert.equal(faderLabel(1),'+6.0 dB')
 assert.equal(faderLabel(faderPosition(1)),'0.0 dB')
 for(const gain of [0,.0001,.1,.5,1,10**.3])close(actual(faderSpec,faderPosition(gain)),gain)
 const sink={},p={TestVol:1,TestPan:0}
 const processor=signal=>busTypes.summer.prepare({n:{channels:['Test']},r:{Test:signal},p,sink,host:{}})
 const mono=processor({v:1})
 mono();close(sink.l,Math.SQRT1_2);close(sink.r,Math.SQRT1_2)
 for(const pan of [-1,-.75,-.25,0,.5,1]){
   p.TestPan=pan;mono()
   close(sink.l**2+sink.r**2,1)
   close(sink.r,Math.sin((pan+1)*Math.PI/4))
 }
 const stereo=processor({contract:{domain:'stereo'},l:.2,r:.6})
 for(const [pan,l,r] of [[0,.2,.6],[-1,.8,0],[1,0,.8],[-.5,.2+.6*Math.SQRT1_2,.6*Math.SQRT1_2]]){
   p.TestPan=pan;stereo();close(sink.l,l);close(sink.r,r)
 }
 p.TestVol=0;stereo();close(sink.l,0);close(sink.r,0)
 const family={inputs:new Map([['summer.Test','osc.Out']]),outputs:{'osc.Out':'audio'},size:2,
   poly:Object.assign(new Set(['osc']),{single:new Set()}),
   stacks:[{signals:{'osc.Out':{v:0}},left:Math.SQRT2,right:0},{signals:{'osc.Out':{v:1}},left:0,right:Math.SQRT2}]}
 p.TestVol=1;p.TestPan=-1
 const spread=busTypes.summer.prepare({n:{id:'summer',channels:['Test']},r:{Test:{}},p,sink,host:{g:{settings:{unison:2}}},family})
 spread();close(sink.l,1);close(sink.r,0)
 console.log('Passed mixer gain, silence, equal-power mono and stereo fold tests.')
}

{
 const {bloom,verify,strips,boundary,sendLinks,removeChannel,reconnect,insertEffect,addSend}=await import('./dist/sketch.js')
 const {Ensemble}=await import('./dist/ensemble.js')
 const {layout}=await import('./dist/graph.js')
 const g=bloom(),strip=strips(g),input=boundary(g,'A','sendin'),output=boundary(g,'A','sendout')
 const fx=g.nodes.find(n=>n.t==='syncdelay')
 assert(!layout(g).delayed.length)
 const e=new Ensemble(48000)
 g.drums[0].hits=[0];strip.p.MainSendA=.5;strip.p.DrumsSendA=1;strip.p.MainPan=1
 verify(g);e.set(g);e.running=true
 const tick=()=>{e.render(new Float32Array(64),new Float32Array(64));return e.parts[0].stacks[0].signals}
 const close=(a,b)=>assert(Math.abs(a-b)<1e-8,a+' != '+b)
 const a=tick()
 const peaks=e.parts[0].stacks[0].meters;assert(peaks.inMainL>0&&peaks.inMainR>0&&peaks[input.id+'R']>0)
 assert(a['strips.MainDry'].r&&a['strips.DrumsDry'].l)
 close(a['strips.MainA'].l,0)
 close(a['strips.MainA'].r,a['strips.MainDry'].r*.125)
 close(a[input.id+'.Stereo'].r,a['strips.MainA'].r+a['strips.DrumsDry'].r)
 e.setKnob('strips','DrumsVol',0)
 const b=tick()
 close(b['strips.DrumsA'].r,0);close(b[input.id+'.Stereo'].r,b['strips.MainA'].r)
 e.setKnob('strips','MainSendA',0)
 const c=tick()
 close(c[input.id+'.Stereo'].r,0);assert(c['strips.MainDry'].r)
 const links=sendLinks(g,'A')
 g.wires=g.wires.filter(w=>!links.some(l=>l[1]===w[1]))
 reconnect(g,'A');reconnect(g,'A');verify(g)
 g.nodes=g.nodes.filter(n=>n!==fx);g.wires=g.wires.filter(w=>!w.some(k=>k.startsWith(fx.id+'.')))
 verify(g)
 const replacement=make('delay');replacement.section='A';insertEffect(g,replacement);g.nodes.push(replacement)
 assert.equal(replacement.p.Mix,1)
 assert(g.wires.some(([a,b])=>a===input.id+'.Mono'&&b==='delay.In'))
 assert(g.wires.some(([a,b])=>a==='delay.Out'&&b===output.id+'.In'))
 g.lanes[0].push({dest:'strips.DrumsSendA',points:[[0,.25],[1,.75]],on:true,shape:'Linear'})
 verify(g)
 removeChannel(g,'A');verify(g);assert(!g.lanes[0].length)
 addSend(g);verify(g);assert.equal(strip.p.MainSendA,0);assert.equal(strip.p.DrumsSendA,0)
 console.log('Passed post-fader taps, shared send sum, dry isolation, reconnection, effect replacement and cleanup.')
}

{
 const {stereoFx,divisions,secondsFor}=await import('./dist/stereo-fx.js')
 const {bloom,addSend,insertEffect,verify,boundary}=await import('./dist/sketch.js')
 const {Ensemble}=await import('./dist/ensemble.js')
 const {resolve}=await import('./dist/voices.js')
 const index=label=>divisions.findIndex(d=>d.label===label)
 const impulse=(t,sr,bpm,patch={},stereo=true)=>{
   const In={contract:{domain:stereo?'stereo':'audio'},l:0,r:0,v:0},Out={}
   const p=Object.fromEntries(Object.entries(types[t].params).map(([k,d])=>[k,d[2]]))
   Object.assign(p,{Mix:1},patch)
   const host={g:{bpm}},s={a:0,b:0,c:0}
   const tick=types[t].prepare({host,sr,s,p,r:{In},o:{Out}})
   return {In,Out,p,tick,host}
 }
 for(const sr of [44100,48000]){
   for(const t of Object.keys(stereoFx)){
     const {In,Out,p,tick}=impulse(t,sr,120)
     p.Mix=0;In.l=.47;In.r=-.22;tick()
     assert.equal(Out.l,.47);assert.equal(Out.r,-.22)
     p.Mix=1;In.l=In.r=0
     let power=0,side=0
     for(let i=0;i<sr;i++){
       tick();power+=Out.l**2+Out.r**2;side+=(Out.l-Out.r)**2
     }
     assert(Number.isFinite(power)&&power>.00001&&side>.00001,t)
     const g=bloom(),n=make(t);g.nodes.push(n)
     g.wires=g.wires.filter(([,d])=>d!=='strips.Main')
     g.wires.push(['vca.Out',t+'.In'],[t+'.Out','strips.Main'])
     verify(g);assert(resolve(g).has(t))
     const e=new Ensemble(sr);e.set(g);e.running=true
     const l=new Float32Array(2048),r=l.slice();e.render(l,r)
     assert(l.some(Boolean)&&r.some(Boolean)&&l.every(Number.isFinite)&&r.every(Number.isFinite))
   }
   for(const bpm of [90,120,175]){
     const {In,Out,tick}=impulse('syncdelay',sr,bpm,{Left:index('1/8.'),Right:index('1/4T'),Feedback:0},false)
     let l=0,r=0,le=0,re=0
     for(let i=0;i<sr;i++){
       In.v=+(i===0);tick();l+=i*Out.l;r+=i*Out.r;le+=Out.l;re+=Out.r
     }
     assert(Math.abs(l-sr*45/bpm)<1e-6&&Math.abs(r-sr*40/bpm)<1e-6)
     assert(Math.abs(le-1)<1e-6&&Math.abs(re-1)<1e-6)
   }
 }
 const test=impulse('syncdelay',48000,120,{Left:index('1/8'),Right:index('1/8'),Feedback:.5,Cross:1})
 test.In.l=1;test.tick();test.In.l=0
 for(let i=1;i<=24000;i++){
   test.tick()
   if(i===12000){assert.equal(test.Out.l,1);assert.equal(test.Out.r,0)}
 }
 assert.equal(test.Out.l,0);assert.equal(test.Out.r,.5)
 test.host.g.bpm=60
 for(let i=0;i<1000;i++)test.tick()
 test.In.l=1;test.tick();test.In.l=0
 for(let i=0;i<24000;i++)test.tick()
 assert(test.Out.l>=1)
 assert.equal(secondsFor(index('1/1.'),35),360/35)
 const g=bloom()
 addSend(g,.3,'reverb')
 const reverb=g.nodes.find(n=>n.t==='reverb')
 assert.equal(reverb.p.Mix,1)
 const fx=make('chorus');fx.section='B';insertEffect(g,fx);g.nodes.push(fx)
 assert(fx.p.Mix<1)
 verify(g)
 assert(g.wires.some(([a,b])=>a===reverb.id+'.Out'&&b==='chorus.In'))
 assert(g.wires.some(([a,b])=>a==='chorus.Out'&&b===boundary(g,'B','sendout').id+'.In'))
 assert(!resolve(g).has('chorus'))
 console.log('Passed stereo effects, dry bypass, poly inserts, stereo chaining, echo timing, cross-feedback and live tempo changes.')
}

{
 const {rollPitches,shiftNotes,laneAmount,applyLane}=await import('./dist/piano-roll.js')
 const chord=[[0,60,2,.75,{id:'a',slur:true,to:'b'}],[0,64,2,.6,{id:'b'}]]
 const rows=rollPitches(0,'Minor',true,chord)
 assert(rows.includes(64)&&!rows.includes(61)) // Keep the borrowed third.
 shiftNotes(chord,30,-1,'',16,rows,1)
 assert.deepEqual(chord.map(n=>n.slice(0,3)),[[14,62,2],[14,65,2]])
 shiftNotes(chord,4,0,'left',16,rows,1)
 assert.deepEqual(chord.map(n=>n.slice(0,3)),[[15,62,1],[15,65,1]])
 shiftNotes(chord,-20,0,'',16,rows,1)
 shiftNotes(chord,2/3,0,'right',16,rows,1/3)
 assert.equal(chord[1][2],400/240)
 applyLane(chord[0],'Velocity',0)
 applyLane(chord[0],'Bend',.25)
 assert.equal(laneAmount(chord[0],'Velocity'),1/127)
 assert.equal(chord[0][4].bend,-.5)
 assert.equal(laneAmount(chord[0],'Bend'),.25)
 assert.equal(chord[0][4].to,'b')
 assert.equal(chord[1][3],.6)

 const {bloom}=await import('./dist/sketch.js')
 const proc=new Rack(),msg=data=>proc.port.onmessage({data:structuredClone(data)})
 const g=bloom()
 msg({g})
 const saved=structuredClone(proc.engine.g.notes)
 msg({seek:.5})
 msg({preview:{pitch:60,velocity:.8}})
 const out=[[new Float32Array(128),new Float32Array(128)]]
 let sounded=false
 for(let i=0;i<140;i++){
   proc.process([],out)
   assert(out[0].every(channel=>channel.every(Number.isFinite)))
   if(out[0][0].some(x=>Math.abs(x)>.0001))sounded=true
 }
 assert(sounded)
 assert.equal(proc.audition,null)
 assert.equal(proc.engine.pos[0],.5)
 assert.deepEqual(proc.engine.g.notes,saved)
 assert(!proc.scratch)
 msg({mode:0,run:true})
 proc.process([],out)
 assert(proc.engine.parts[0].events.pool.some(v=>v.state==='held'&&v.pitch===58))
 msg({mode:1,run:true})
 const main=proc.engine.pos[0]
 msg({preview:{pitch:69,velocity:.5}})
 proc.process([],out)
 assert(proc.scratch.pos[1]>0)
 assert.equal(proc.engine.pos[0],main)
 assert.deepEqual(proc.engine.g.notes,saved)
 console.log('Passed piano roll selection transforms, folding, expression, isolated note preview and ruler seek.')
}

{
 const {bloom}=await import('./dist/sketch.js')
 const {assignPattern,editNotes,expand,checkPatterns,resizeSong}=await import('./dist/patterns.js')
 const {drawSlide,slidePitch,validSlide}=await import('./dist/slides.js')
 const {Ensemble}=await import('./dist/ensemble.js')
 const {identity}=await import('./dist/music.js')
 const song=bloom()
 const base=[0,60,4,.8,{id:'glide',bend:.5}],note=structuredClone(base)
 drawSlide(note,base,2,4,72)
 assert(validSlide(note[4].slides))
 assert(!validSlide([[.5,3],[.4,5]]))
 assert.equal(slidePitch(60,note[4].slides,.5),60)
 assert.equal(slidePitch(60,note[4].slides,.75),66)
 assert.equal(slidePitch(60,note[4].slides,1),72)
 const fall=structuredClone(note)
 drawSlide(fall,note,4,6,53)
 assert.equal(slidePitch(60,fall[4].slides,.5),66)
 assert.equal(slidePitch(60,fall[4].slides,1),53)
 song.bpm=120;song.notes[0]=[note,[0,48,4,.6,{id:'constant'}]]
 for(let i=1;i<4;i++)assignPattern(song,i,1)
 assignPattern(song,1,2)
 assert.deepEqual(song.patterns.order,[1,2,1,1])
 assert.equal(song.notes[0].length,6)
 assert.equal(new Set(song.notes[0].map(n=>n[4].id)).size,6)
 const scratch=structuredClone(song.notes[1])
 editNotes(song,()=>song.notes[0].push(...identity([[16,47,3,.8]])))
 editNotes(song,()=>song.notes[0].find(n=>n[0]===32&&n[1]===60)[3]=.65)
 assert.equal(song.notes[0].filter(n=>n[3]===.65).length,3)
 assert.deepEqual(song.notes[1],scratch)
 const loaded=JSON.parse(JSON.stringify(song))
 loaded.notes[0]=[]
 checkPatterns(loaded,ns=>assert(ns.every(n=>!n[4].slides||validSlide(n[4].slides))))
 assert.deepEqual(loaded.notes[0],song.notes[0])
 const ensemble=new Ensemble(48000)
 ensemble.set(loaded);ensemble.running=true
 const tick=n=>ensemble.render(new Float32Array(n),new Float32Array(n))
 tick(18001)
 const voice=p=>ensemble.parts[0].stacks.find(h=>ensemble.parts[0].events.pool[h.slot].pitch===p&&h.performance.bus.Gate.v).performance.bus
 assert.equal(voice(60).Pitch.v,66)
 assert.equal(voice(60).Bend.v,.375)
 assert.equal(voice(60).Gate.v,1)
 assert.equal(voice(60).Trigger.v,0)
 assert.equal(voice(48).Pitch.v,48)
 loaded.loop=[1,3];ensemble.set(loaded)
 assert.equal(ensemble.bar,1)
 tick(2)
 assert.equal(voice(47).Gate.v,1)
 ensemble.bar=2;ensemble.pos[0]=1-ensemble.delta*.5;tick(2)
 assert.equal(ensemble.bar,1)
 assert.equal(voice(47).Gate.v,1)
 assignPattern(song,2,'unique')
 assert.deepEqual(song.patterns.order,[1,2,3,1])
 editNotes(song,()=>song.notes[0]=song.notes[0].filter(n=>n[0]!==32))
 assert.deepEqual(song.notes[0].map(n=>n[0]),[0,0,16,48,48])
 assignPattern(song,1,0)
 assert(!song.notes[0].some(n=>n[0]===16))
 assignPattern(song,1,2)
 assert(song.notes[0].some(n=>n[0]===16))
 resizeSong(song,2);resizeSong(song,4)
 song.meter=[3,4];expand(song)
 assert.deepEqual(song.notes[0].map(n=>n[0]),[0,0,12,36,36])
 const connected=bloom()
 connected.notes[0]=[[0,60,1,.8,{id:'first',slur:true,to:'second'}],[1,62,1,.8,{id:'second'}]]
 assignPattern(connected,1,1)
 assert.equal(connected.notes[0][2][4].to,connected.notes[0][3][4].id)
 assert.notEqual(connected.notes[0][0][4].to,connected.notes[0][3][4].id)
 console.log('Passed continuous polyphonic pitch slides, linked patterns, variations, loop wrap, meter, saved data and slur identity.')
}
{
 const {midi,readMidi}=await import('./dist/midi.js')
 const {slidePitch}=await import('./dist/slides.js')
 const ns=[[0,60,4,.8,{slides:[[.75,0],[1,7]]}],[0,62,4,.7,{slides:[[.5,-12],[1,0]]}],[0,48,4,.9],[4,65,2,.9,{slides:[[1,-5]]}]]
 const written=midi({meter:[4,4],bpm:120,notes:[ns]})
 const read=readMidi(written.buffer)
 assert.equal(read.length,4)
 for(const n of ns){
   const got=read.find(a=>a[1]===n[1])
   for(const u of [0,.25,.5,.75,.875,1])assert(Math.abs(slidePitch(got[1],got[4]?.slides,u)-slidePitch(n[1],n[4]?.slides,u))<.025)
 }
 console.log('Passed independent MIDI pitch bends, held chord tones and channel reuse.')
}
{
 const {assignPattern,replaceBars}=await import('./dist/patterns.js')
 const {bloom}=await import('./dist/sketch.js')
 const g=bloom()
 for(let i=1;i<4;i++)assignPattern(g,i,1)
 replaceBars(g,1,3,[[16,55,1,.5],[32,56,1,.75]])
 assert.deepEqual(g.patterns.order,[1,2,3,1])
 assert.deepEqual(g.notes[0].filter(n=>n[0]>=16&&n[0]<48).map(n=>n[1]),[55,56])
 assert.equal(g.notes[0].length,16)
}
{
 const {dragVelocity}=await import('./dist/piano-roll.js')
 const notes=[[0,48,1,81/127,{id:'a'}],[0,55,3,102/127,{id:'b'}]]
 const initial=notes.map(n=>n[3])
 dragVelocity(notes,initial,-70)
 assert.deepEqual(notes.map(n=>n[3]),[1,1])
 dragVelocity(notes,initial,40)
 assert.deepEqual(notes,[[0,48,1,41/127,{id:'a'}],[0,55,3,62/127,{id:'b'}]])
 dragVelocity(notes,initial,130)
 assert.deepEqual(notes.map(n=>n[3]),[1/127,1/127])
 console.log('Passed relative velocity dragging, MIDI bounds and reversal.')
}
{
 const {bloom}=await import('./dist/sketch.js')
 const {groove,feels,checkSwing}=await import('./dist/groove.js')
 const {count}=await import('./dist/rhythm.js')
 const {midi,readMidi}=await import('./dist/midi.js')
 const {Ensemble}=await import('./dist/ensemble.js')
 const g=bloom()
 assert.equal(groove(g),null)
 assert.throws(()=>checkSwing({feel:'other',amount:10}))
 assert.throws(()=>checkSwing({feel:'Push',amount:-1}))
 for(const meter of [[4,4],[6,8],[7,16],[3,4],[1,16]]){
   for(const feel in feels){
     const doc={meter,swing:{feel,amount:100}},len=count(doc),clock=groove(doc)
     let prev=-1
     for(let i=0;i<=2*len*24;i++){
       const t=i/24,x=clock.time(t)
       assert.ok(x>prev)
       assert.ok(Math.abs(clock.position(x)-t)<1e-9)
       if(t%len===0)assert.equal(x,t)
       prev=x
     }
   }
 }
 g.bpm=120;g.notes[0]=[[1,60,1,.8]];g.drums[0].hits=[6]
 const engine=new Ensemble(48000)
 engine.set(g);engine.running=true
 const score=()=>engine.parts[0].events.programs[0][0]
 assert.equal(score().start,6000)
 g.swing={feel:'16th swing',amount:100};engine.set(g)
 assert.deepEqual([score().start,score().end],[8000,12000])
 const play=n=>engine.render(new Float32Array(n),new Float32Array(n))
 play(8000)
 const gate=()=>engine.parts[0].events.pool[0].state
 assert.equal(gate(),'idle')
 assert.equal(engine.kit[0].next,0)
 play(1)
 assert.equal(gate(),'held')
 assert.ok(engine.kit[0].fired)
 assert.deepEqual(readMidi(midi(g).buffer)[0].slice(0,3),[4/3,60,2/3])
 assert.deepEqual(g.notes[0][0].slice(0,3),[1,60,1])
 g.swing={feel:'Lilt',amount:0};engine.set(g)
 assert.equal(score().start,6000)
 console.log('Passed swing timing, straight reset, odd meters, simultaneous note and kit onset, live updates and MIDI timing.')
}
{
 const {bloom}=await import('./dist/sketch.js')
 const {assignDrum,drumNumber,drumLane,writableLane,addPad,removePad,checkDrumPatterns}=await import('./dist/drum-patterns.js')
 const {assignPattern,resizeSong}=await import('./dist/patterns.js')
 const {Ensemble}=await import('./dist/ensemble.js')
 const {applyBeat,drumMarkup}=await import('./dist/drum-editor.js')
 const g=bloom()
 g.bpm=120;g.swing={feel:'8th swing',amount:67}
 g.drums[0].hits=[0];g.drums[0].steps={0:{vel:.3}}
 assignPattern(g,1,1)
 assert.equal(drumNumber(g,1),1)
 assert.equal(assignDrum(g,1,'unique'),2)
 writableLane(g,1,0).steps[0].vel=.8
 assert.equal(drumLane(g,1,0).steps[0].vel,.3)
 assert.deepEqual(g.patterns.order,[1,1])
 resizeSong(g,4)
 assignDrum(g,2,0);assignDrum(g,3,1)
 assert.deepEqual(g.drumPatterns.order,[1,2,0,1])
 assert.equal(drumLane(g,0,0),null)
 assert.equal(writableLane(g,3,0),writableLane(g,0,0))
 const tick=(e,n)=>e.render(new Float32Array(n),new Float32Array(n))
 const e=new Ensemble(2400);e.set(g);e.running=true
 tick(e,2)
 const kick=e.kit[0]
 assert.equal(kick.vol,.3)
 tick(e,4800);assert.equal(kick.vol,.8)
 tick(e,4800);assert.equal(kick.event.id,2)
 tick(e,4800);assert.equal(kick.vol,.3);assert.equal(kick.event.id,3)
 tick(e,4800);assert.equal(kick.event.id,4)
 g.drums[1].solo=true;e.set(g);assert.equal(e.kit[0].silent,true);assert.equal(!!e.kit[1].silent,false)
 g.drums[1].muted=true;e.set(g);assert.equal(e.kit[1].silent,true)
 g.loop=[1,3]
 const loop=new Ensemble(2400);loop.set(g);loop.running=true
 tick(loop,9603);assert.equal(loop.bar,1);assert.equal(loop.kit[0].event.id,2)
 const scratch=new Ensemble(2400);scratch.mode=1;scratch.set(g);scratch.running=true
 tick(scratch,4802);assert.equal(scratch.kit[0].event.id,0);assert.equal(scratch.bar,0)
 assert.deepEqual(writableLane(g,2,3).hits,[])
 assert.equal(drumNumber(g,2),3)
 const i=addPad(g,6)
 applyBeat(g,2,'Broken beat')
 assert.ok(writableLane(g,2,i).hits.length)
 assert.deepEqual(writableLane(g,0,i).hits,[])
 assert.deepEqual(writableLane(g,0,0).hits,[0])
 removePad(g,i)
 const saved=JSON.parse(JSON.stringify(g))
 checkDrumPatterns(saved,()=>{})
 assert.ok(drumMarkup(saved,2).includes('Beat 03'))
 saved.drumPatterns.order[1]=17
 assert.throws(()=>checkDrumPatterns(saved,()=>{}))
 console.log('Passed independent drum patterns, linked hits, rest, clone, kit edits, loop, solo, scratch isolation and serialization.')
}
{
 const {bloom}=await import('./dist/sketch.js')
 const {preset,Ensemble}=await import('./dist/ensemble.js')
 const {pollen}=await import('./dist/modules.js')
 const {describe,readDocument}=await import('./dist/recipe.js')
 const {guide,sample,exampleProject}=await import('./dist/agent-guide.js')
 const {documentOf,fromLegacy,patchOf,partOf,prepare,labels}=await import('./dist/documents.js')
 const {put}=await import('./dist/file-desk.js')
 const base=bloom()
 const song=prepare(base,readDocument(exampleProject)).g
 assert.equal(song.notes[0].length,8)
 assert.deepEqual(song.drumPatterns.order,[1,2])
 song.loops=[{notes:structuredClone(song.notes[1]),lanes:[{dest:'osc.Tune',on:true,shape:'Step',points:[[0,0],[1,1]]}]}]
 song.loop=[1,2]
 const original=structuredClone(song)
 const music=documentOf(song,'sketch')
 const patch=readDocument(sample)
 assert.equal(patch.kind,'patch')
 assert.ok(!('drums' in patch.patch)&&!('notes' in patch.patch))
 const sound=prepare(song,patch).g
 assert.equal(sound.name,'Copper Rain')
 assert.deepEqual(documentOf(sound,'sketch'),music)
 assert.equal(sound.volume,song.volume)
 const forged=structuredClone(patch)
 Object.assign(forged.patch,{notes:[[],[]],drums:[],bpm:40,patterns:null,volume:0,sketchName:'Lost'})
 assert.deepEqual(documentOf(prepare(song,forged).g,'sketch'),music)
 const rack=patchOf(sound)
 const newMusic=prepare(sound,documentOf(base,'sketch')).g
 assert.deepEqual(patchOf(newMusic),rack)
 assert.deepEqual(newMusic.notes,base.notes)
 assert.equal(newMusic.volume,sound.volume)
 assert.deepEqual(song,original)
 const drums=readDocument('Voltaflora drums 1 "Break"\nBars 3\nMeter 7/8\nDrum order 1 0 1\nBeat 1\nHits 1 at 0 10\nHit 2 at 4 velocity 0.9 chance 75 ratchets 2')
 const beat=prepare(song,drums).g
 assert.deepEqual(beat.meter,[4,4])
 assert.equal(beat.bars,3)
 assert.deepEqual(beat.notes,song.notes)
 assert.deepEqual(beat.patterns.order,[1,1,0])
 assert.equal(beat.drumPatterns.bank[1][1].steps[24].repeat,2)
 const melody=readDocument('Voltaflora notes 1 "Theme"\nPlay Bb3 at 4/3 for 2 velocity 0.6 slur')
 const edit=prepare(beat,melody).g
 assert.deepEqual(edit.notes[0][0],[4/3,58,2,.6,{slur:true}])
 assert.deepEqual(edit.notes[1],beat.notes[1])
 assert.deepEqual(edit.drumPatterns,beat.drumPatterns)
 assert.deepEqual(edit.drums,beat.drums)
 assert.deepEqual(patchOf(edit),patchOf(beat))
 assert.equal(edit.bars,3)
 assert.deepEqual(put(put([patch],{...drums,name:patch.name}),patch).map(x=>x.kind),['patch','drums'])
 console.log('Passed independent patch, sketch, notes and drums, preserved scratchpad and linked patterns, and same-name saves.')
 assert.ok(guide().includes(sample)&&guide().includes(exampleProject))
 for(const old of [base,factory(),pollen(),...['confluence','complex','mycelium','prism'].map(preset)]){
   const legacy=fromLegacy(old)
   const saved=prepare(base,legacy).g
   assert.deepEqual(documentOf(prepare(song,partOf(legacy,'patch')).g,'sketch'),music)
   for(const k in labels){
     const doc=documentOf(saved,k)
     assert.deepEqual(readDocument(JSON.stringify(doc)),JSON.parse(JSON.stringify(doc)))
     const a=prepare(base,readDocument(JSON.stringify(doc))).g
     const b=prepare(base,readDocument(describe(saved,k))).g
     assert.equal(describe(b,k),describe(a,k))
   }
 }
 const advanced=sample+'Configure bell.modWave "Saw"\nConfigure bell.back -0.35\nSet strips.MainVol to +6 dB\nAutomate tone.Cutoff Smooth [[0,0.4],[1,0.2]]\nAutomate scratch tone.Res Step off [[0,0],[1,1]]\n'
 const modified=prepare(song,readDocument(advanced)).g
 const other=patchOf(base)
 for(const src of [JSON.stringify(documentOf(modified,'project','Session',other,'B')),describe(modified,'project','Session',other,'B')]){
   const d=readDocument(src)
   const {g,alternate,bank}=prepare(base,d)
   assert.equal(g.projectName,'Session')
   assert.equal(g.sketchName,'Dusk')
   assert.equal(bank,'B')
   assert.equal(alternate.name,'Daybreak')
   assert.equal(g.name,'Copper Rain')
   assert.equal(g.nodes.find(n=>n.t==='complex').modWave,'Saw')
   assert.deepEqual(g.lanes,modified.lanes)
   assert.equal(g.notes[0].length,8)
   assert.deepEqual(g.notes[0][3][4].slides,[[.5,0],[1,-2]])
   assert.deepEqual(g.loop,[1,2])
   assert.deepEqual(g.loops[0].lanes,song.loops[0].lanes)
   assert.equal(g.drumPatterns.bank[2][2].steps[84].repeat,3)
   assert.equal(g.volume,song.volume)
   for(const k of ['patch','notes','drums','sketch'])assert.equal(partOf(d,k).kind,k)
 }
 const audio=structuredClone(sound)
 for(const drum of audio.drums)drum.muted=true
 const player=new Ensemble(12000)
 player.set(audio);player.running=true
 const l=new Float32Array(6000),r=l.slice()
 player.render(l,r)
 for(const channel of [l,r])assert.ok(channel.every(Number.isFinite)&&channel.some(x=>Math.abs(x)>.001))
 console.log('Passed JSON and command text across all seven presets, full A/B session, automation and audible example patch.')
 for(const bad of ['Add nonexistent','Set tone.Frequence to 2','Set tone.Res to 99','Connect note.Gate to bell.Missing','Play C4 at 1 for 3','Map note.Gate to tone.Res by 2']){
   assert.throws(()=>readDocument(sample+bad),/Line \d+/)
 }
 assert.throws(()=>readDocument('{"__proto__":{"unsafe":1}}'))
 assert.throws(()=>readDocument('Voltaflora project 1 "Incomplete"\nPatch "X"\nAdd osc'))
 assert.throws(()=>prepare(song,readDocument(sample+'Voices 17')))
 assert.throws(()=>prepare(song,readDocument(sample+'Automate tone.Res Step [[0,1],[0.6,0]]')))
 assert.throws(()=>prepare(song,{...drums,bars:5}))
 assert.deepEqual(song,original)
 console.log('Passed invalid import diagnostics and atomic rejection.')
}
{
 const {hitStroke}=await import('./dist/drum-editor.js')
 const left={button:0},right={button:2},remove={...left,shiftKey:true}
 const original={vel:.4,chance:75,repeat:3,shift:-24,pitch:48,sound:1}
 const lane={hits:[0,12],steps:{0:{...original},12:{vel:.6}}}
 const snapshot=structuredClone(lane)
 const select=hitStroke(lane,0,'Chance',left)
 assert.equal(select.changed,false)
 select.apply(0,0,0)
 assert.equal(select.changed,false)
 select.apply(6,0,0)
 assert.equal(select.changed,true)
 assert.deepEqual(select.d.hits,[0,12,6])
 assert.deepEqual(select.d.steps[0],original)
 const silent=hitStroke(lane,6,'Chance',right)
 silent.apply(6,20,.2)
 assert.equal(silent.changed,false)
 assert.deepEqual(silent.d,lane)
 const erase=hitStroke(lane,0,'Ratchets',remove)
 erase.apply(0,0,0)
 assert.deepEqual(erase.d,{hits:[12],steps:{12:{vel:.6}}})
 erase.apply(12,0,0)
 assert.deepEqual(erase.d,{hits:[],steps:{}})
 const curve=hitStroke(lane,0,'Chance',left,true)
 curve.apply(6,20,.4);curve.apply(12,20,.4)
 assert.deepEqual(curve.d.hits,lane.hits)
 assert.deepEqual(curve.d.steps[12],{vel:.6,chance:40})
 for(const [axis,k,low,high,delta,expected] of [
   ['Velocity','vel',1/127,1,-30,82/127],
   ['Chance','chance',0,100,30,50],
   ['Ratchets','repeat',1,8,-30,5],
   ['Nudge','shift',-240,240,-30,96]
 ]){
   for(const graph of [false,true]){
     const stroke=hitStroke(lane,0,axis,right,graph)
     assert.equal(stroke.changed,false)
     for(const [dy,value] of [[1000,low],[-1000,high],[delta,expected],[0,original[k]]]){
       // Horizontal drift never transfers the edit to another hit.
       stroke.apply(12,dy,.92)
       assert.equal(stroke.changed,dy!==0)
       assert.deepEqual(stroke.d.steps[0],{...original,[k]:value})
       assert.deepEqual(stroke.d.steps[12],lane.steps[12])
       assert.deepEqual(lane,snapshot)
     }
   }
 }
 const defaults=hitStroke({hits:[0]},0,'Nudge',right)
 defaults.apply(0,6,0);assert.equal(defaults.d.steps[0].shift,-24)
 defaults.apply(0,0,0);assert.equal(defaults.changed,false)
 assert.ok(!('shift' in defaults.d.steps[0]))
 console.log('Passed hit selection, painting, Shift erase, and right-drag range, isolation and reversal on all four drum axes.')
}
{
 const {spelling,staffLayout}=await import('./dist/score.js')
 const {identity,defaults}=await import('./dist/music.js')
 const {bloom}=await import('./dist/sketch.js')
 const {rollMarkup,pianoNav}=await import('./dist/piano-roll.js')
 const g=bloom(),notes=identity(g.notes[0]),sel=[notes[0]]
 const before=structuredClone(notes)
 const options={g,notes,start:0,end:16,height:340,width:1006,step:60,inset:23,clef:'Grand',acc:'Key',root:0,scale:'Minor'}
 const layout=staffLayout(options)
 assert.equal(layout.noteName(63),'E♭4')
 assert.equal(layout.movePitch(55,1),56)
 assert.equal(layout.pitchAt(layout.yFor(63)),63)
 assert.equal(staffLayout({...options,acc:'0'}).pitchAt(layout.yFor(63)),64)
 assert.equal(staffLayout({...options,acc:'1'}).pitchAt(layout.yFor(63)),65)
 assert.equal(spelling(7,'Major').noteName(66),'F♯4')
 for(const clef of ['Grand','Treble','Bass']){
   const staff=staffLayout({...options,clef})
   for(const p of [36,43,48,50,51,53,55,56,58,60,62,63,65,67,68,70,72,84]){
     assert.equal(staff.pitchAt(staff.yFor(p)),p)
     assert.equal(staff.movePitch(p,0),p)
   }
   const markup=staff.render(notes,new Set([notes[0][4].id]),['#fff'],'#ffa')
   assert.doesNotMatch(markup,/NaN|undefined|Infinity/)
   assert.equal((markup.match(/data-midi=/g)||[]).length,notes.length)
   assert.ok(markup.includes('data-resize="right"'))
 }
 const focused=staffLayout({...options,start:16,end:32,notes:[]})
 assert.equal(focused.xFor(16),layout.xFor(0))
 assert.equal(focused.xFor(20),layout.xFor(4))
 assert.deepEqual(notes,before)
 for(const page of ['Roll','Score']){
   const markup=rollMarkup({g,config:defaults,sel,visible:notes,snap:'1/16',mode:0,voice:1,notation:page==='Score'?{clef:'Grand',length:'1/8',acc:'Key'}:null})
   assert.ok(markup.includes('1 selected')&&markup.includes('prLane')&&markup.includes('Note details'))
 }
 assert.ok(pianoNav(g,'','Roll').includes('Import MIDI'))
 assert(!pianoNav(g,'','Drums').includes('Import MIDI'))
 console.log('Passed staff pitch and key mapping, clefs, focused bar timing, note selection and shared editing controls.')
}

{
 const {ensureKit,padPatch}=await import('./dist/kit.js')
 const {bloom}=await import('./dist/sketch.js')
 const {prepare,documentOf}=await import('./dist/documents.js')
 const {readDocument,describe}=await import('./dist/recipe.js')
 const {guide}=await import('./dist/agent-guide.js')
 const {removePad}=await import('./dist/drum-patterns.js')
 const {pcm,importSample}=await import('./dist/percussion.js')
 const {Ensemble}=await import('./dist/ensemble.js')
 const song=bloom(),kit=ensureKit(song)
 const start=(g,samples=128)=>{
   const e=new Ensemble(48000)
   e.set(g);e.running=true
   const l=new Float32Array(samples),r=new Float32Array(samples)
   e.render(l,r)
   assert.ok(l.every(Number.isFinite)&&r.every(Number.isFinite))
   return e
 }
 for(const row of song.drums){row.hits=[];row.steps={}}
 song.drums[0].hits=[0];song.drums[0].steps[0]={vel:.65,pitch:40,repeat:3}
 song.drums[1].hits=[0]
 kit.pads[1].patch=padPatch('snare')
 const a=kit.pads[1].patch
 a.mods.push({src:'pad1.Velocity',dest:'snare.Decay',depth:.2,curve:1})
 a.wires.push(['pad6.Event','unpack.In'])
 a.nodes.push(make('unpack'))
 song.mods.push({src:'pad1.Gate',dest:'filter.Res',depth:.2,curve:1})
 const e=start(song)
 assert.ok(e.kit[0].part.peak>0&&e.kit[1].part.peak>0&&e.bus.peak>0)
 assert.equal(e.kit[1].part.stacks[0].signals['pad1.Velocity'].v,.65)
 assert.equal(e.kit[0].signals.Ratchets.v,3)
 assert.equal(e.kit[0].signals.Event.pitch,40)
 assert.equal(e.monitor.signals['mainHeld.Pitch'].v,48)
 assert.equal(e.monitor.signals['pad1.Gate'].v,1)
 e.setKnob('sampler','Gain',.3,0)
 assert.equal(kit.pads[0].patch.nodes.find(n=>n.t==='sampler').p.Gain,.3)
 assert.equal(kit.pads[2].patch.nodes.find(n=>n.t==='sampler').p.Gain,.5)
 song.drums[0].steps[0].chance=0
 assert.equal(start(song).kit[0].part.peak,0)
 song.drums[0].steps[0].chance=100
 const wav=await importSample({name:'hit.wav',arrayBuffer:async()=>new ArrayBuffer(0)},{decodeAudioData:async()=>({sampleRate:48000,numberOfChannels:2,length:4,getChannelData:i=>Float32Array.of(i?-.75:.5,.5,.3,.2)})})
 const sampler=kit.pads[0].patch.nodes.find(n=>n.t==='sampler')
 sampler.sample=wav
 assert.equal(pcm(wav).right[0],-.75)
 assert.ok(start(song).kit[0].part.peak>0)
 for(const kind of ['kit','project']){
   const source=describe(song,kind),d=readDocument(source)
   const restored=prepare(song,d).g
   assert.equal(restored.kit.pads[0].patch.nodes.find(n=>n.t==='sampler').sample.id,wav.id)
   assert.equal(restored.kit.pads[1].patch.mods[0].src,'pad1.Velocity')
   assert.equal(describe(restored,"drums"),describe(song,"drums"))
   assert.ok(start(restored).bus.peak>0)
 }
 const example=guide().match(/Voltaflora kit 1 "Wire kit"[\s\S]*?\n\n/)[0]
 const loaded=prepare(song,readDocument(example)).g
 assert.equal(loaded.kit.bus.wires.filter(w=>w[0]==='kit.Pair').length,1)
 assert.deepEqual(documentOf(song,'sketch'),documentOf(loaded,'sketch'))
 const bad=documentOf(song,'kit');bad.kit.pads[0].gate=-1
 assert.throws(()=>prepare(song,bad))
 removePad(song,4)
 assert.ok(a.wires.some(([src])=>src==='pad5.Event'))
 console.log('Passed modular kits, mixed pad voices, typed cross-patch events, chance, stereo sample data, isolated edits, kit/project text, removal and agent example.')
}

{
 const {categories}=await import('./dist/catalog.js')
 const {zoom,trim,pointAt,windowOf}=await import('./dist/waveform.js')
 const {playheads}=await import('./dist/playheads.js')
 const {expressionBar}=await import('./dist/views.js')
 const {bloom}=await import('./dist/sketch.js')
 const {ensureKit}=await import('./dist/kit.js')
 const {Ensemble}=await import('./dist/ensemble.js')
 const hidden=['summer','kit','strips','sendin','sendout','busin','sidechain','stereoout']
 assert.deepEqual(Object.values(categories).join(' ').split(' ').sort(),Object.keys(types).filter(k=>!hidden.includes(k)).sort())
 const song=bloom(),n=ensureKit(song).pads[0].patch.nodes.find(n=>n.t==='sampler')
 assert.equal(pointAt(n,26,9,430,125),'Start')
 assert.equal(pointAt(n,404,100,430,125),'End')
 assert.equal(pointAt(n,200,120,430,125),'overview')
 zoom(n,4,.25)
 const v=windowOf(n)
 assert.equal(v.left+v.span*.25,.25)
 assert.equal(v.span,.25)
 zoom(n,.25)
 assert.equal(v.left,0)
 n.p.Start=trim(n,'Start',.25)
 n.p.End=trim(n,'End',.75)
 assert.ok(trim(n,'End',0)>.25&&trim(n,'Start',1)<.75)
 assert.equal(pointAt(n,108,50,430,125),'Start')
 assert.equal(pointAt(n,322,50,430,125),'End')
 const basic=()=>expressionBar(song,false,null,'pad1','')
 assert.ok(!basic().includes('note.Bend')&&basic().includes('note.Trigger'))
 song.mods.push({src:'note.Bend',dest:'filter.Cutoff',curve:1,depth:.1})
 assert.ok(basic().includes('note.Bend'))
 song.drums[0].hits=[0]
 const e=new Ensemble(48000)
 function step(frames){
   e.render(new Float32Array(frames),new Float32Array(frames))
   return playheads(e.kit[0].part).sampler?.[0]
 }
 e.set(song);e.running=true
 assert.ok(Math.abs(step(3600)-.35)<.0001)
 assert.equal(step(15000),undefined)
 n.p.Reverse=1;e.kit=[];e.parts=[];e.pos[0]=0;e.set(song)
 assert.ok(Math.abs(step(3600)-.65)<.0001)
 console.log('Passed catalog coverage, compact note sockets, waveform handle targets, trim bounds, anchored zoom and forward/reverse playheads.')
}

{
 const {readDocument,describe}=await import('./dist/recipe.js')
 const {documentOf,prepare}=await import('./dist/documents.js')
 const {bloom}=await import('./dist/sketch.js')
 const {ensureKit}=await import('./dist/kit.js')
 const {expressionBar}=await import('./dist/views.js')
 const {help}=await import('./dist/hints.js')
 const song=bloom()
 ensureKit(song)
 song.mods.push({src:'pad1.Trigger',via:'mainHeld.Trigger',dest:'filter.Cutoff',depth:.4,curve:1})
 const text=describe(song,'project','Onset')
 assert.match(text,/Connect note\.Trigger to sampler\.Trigger/)
 assert.doesNotMatch(text,/\.Onset/)
 // Downgrade only the old note source ports, never a sampler's own Trigger input.
 const legacy=s=>s.replace(/(note|pad1|mainHeld)\.Trigger/g,'$1.Onset')
 for(const src of [legacy(text),legacy(JSON.stringify(documentOf(song,'project','Onset')))]){
   const doc=readDocument(src)
   const {g}=prepare(song,doc)
   assert.equal(g.projectName,'Onset')
   assert.ok(g.kit.pads[0].patch.wires.some(([a,b])=>a==='note.Trigger'&&b==='sampler.Trigger'))
   assert.ok(g.mods.some(m=>m.src==='pad1.Trigger'&&m.via==='mainHeld.Trigger'))
   assert.doesNotMatch(describe(g,'project'),/\.Onset/)
 }
 const bar=expressionBar(song,true,null,'pad1','')
 assert.match(bar,/data-port="pad1.Trigger"/)
 assert.match(bar,/data-port="note.Trigger"/)
 assert.match(bar,/2 ms pulse/)
 assert.match(bar,/Stays high while the note is held/)
 assert.doesNotMatch(bar,/Onset/)
 assert.doesNotMatch(help({title:'"><img src=x>'}),/<img/)
 console.log('Passed Trigger labels, typed patch and kit round trips, legacy wire and modulation paths, and escaped help.')
}

{
 const {bloom}=await import('./dist/sketch.js')
 const {ensureKit,padPatch}=await import('./dist/kit.js')
 const {nameOf,documentOf,prepare}=await import('./dist/documents.js')
 const {loadTarget}=await import('./dist/file-desk.js')
 const song=bloom()
 ensureKit(song)
 assert.equal(nameOf(song,'project'),'Untitled project')
 song.projectName='Night orchard'
 song.kit.pads[1].pan=.35
 const patch=padPatch('osc')
 const doc={voltaflora:1,kind:'patch',name:'Bell',patch}
 const before=structuredClone(song)
 const pad=prepare(song,doc,null,'A',1)
 assert.deepEqual(song,before)
 assert.equal(pad.padIndex,1)
 assert.equal(pad.g.kit.pads[1].patch.name,'Bell')
 assert.equal(pad.g.kit.pads[1].pan,.35)
 assert.equal(pad.g.kit.pads[0].patch.name,before.kit.pads[0].patch.name)
 assert.equal(pad.g.name,song.name)
 assert.deepEqual(pad.g.wires,song.wires)
 assert.equal(loadTarget(song,'patch',pad.padIndex).destination,'Drum pad 02')
 assert.equal(loadTarget(song,'patch',0).replaces,song.kit.pads[0].patch.name)
 assert.equal(loadTarget(song,'patch',null,'B').destination,'Main instrument · Bank B')
 assert.equal(loadTarget(song,'project',0).replaces,'Night orchard')
 assert.throws(()=>prepare(song,doc,null,'A',99),/unavailable/)
 const main=prepare(song,doc)
 assert.equal(main.g.name,'Bell')
 assert.equal(main.g.kit.pads[1].patch.name,song.kit.pads[1].patch.name)
 assert.equal(nameOf(main.g,'project'),'Night orchard')
 const project=documentOf(main.g,'project')
 assert.equal(prepare(song,project).g.projectName,'Night orchard')
 console.log('Passed stable project identity, isolated pad and main loads, validation, and confirmation destinations.')
}
{
 const {bend,drape,fanOut}=await import('./dist/cables.js')
 const path=bend([[1,2],[1,2],[1,16],[280,16],[280,95],[283,95]])
 assert.match(path,/^M1,2 .*Q.*C.*Q.*283,95$/)
 assert.doesNotMatch(path,/NaN|Infinity/)
 assert.match(drape([10,90],[62,90],21),/^M10,90 C10,118 62,118 62,90$/)
 const panel={},port=left=>({closest:()=>panel,getBoundingClientRect:()=>({left})})
 const a=port(10),b=port(20),sockets=new Map([['n',port(0)],['a',a],['b',b]])
 const fan=fanOut([['n','b'],['n','hidden'],['n','a']],sockets)
 assert.deepEqual(fan.get(a),{i:0,n:2})
 assert.deepEqual(fan.get(b),{i:1,n:2})
 console.log('Passed curved routes, short leads, hidden endpoints and expression bundle ordering.')
}
{
 const {branches,targets,withBranch}=await import('./dist/cable-map.js')
 const {bloom}=await import('./dist/sketch.js')
 const g=bloom(),uid=t=>t+'_test'
 const [direct]=branches(g,'note.Pitch','complex.Pitch',uid)
 assert.equal(direct.source,'note.Pitch')
 const destinations=targets(g,direct.source,'filter.In')
 assert.equal(destinations[0].id,'filter')
 assert(!destinations.some(group=>group.id==='strips'))
 const [src,dest]=g.wires.find(([s])=>s==='strips.DrumsA')
 const old=structuredClone(g)
 const [left,right]=branches(g,src,dest,uid)
 assert.equal(left.source,'split_test.L')
 assert.equal(right.source,'split_test.R')
 assert.equal(right.node.section,'A')
 const patch=withBranch(g,src,right)
 patch.mods=[...patch.mods,{src:right.source,dest:'filter.Cutoff',depth:-.2,curve:1}]
 validate(patch)
 assert(patch.wires.some(([a,b])=>a===src&&b===dest))
 assert.equal(branches(patch,src,dest,uid)[1].node,null)
 assert.deepEqual(g,old)
 assert.throws(()=>validate({...g,mods:[{src,dest:'filter.Cutoff',depth:.1,curve:1}]}),/decoder/)
 for(const [t,key,decoder] of [['collect','Out','chordread'],['event','Event','unpack'],['spectrum','Bins','band']]){
   const extra={...g,nodes:[...g.nodes,make(t)]}
   const [branch]=branches(extra,t+'.'+key,'filter.In',uid)
   assert.equal(branch.node.t,decoder)
   validate(withBranch(extra,t+'.'+key,branch))
 }
 const frames={...g,nodes:[...g.nodes,make('buffer'),make('spectrum')],wires:[...g.wires,['buffer.Frame','spectrum.Frame']]}
 const [level]=branches(frames,'buffer.Frame','spectrum.Frame',uid)
 const bins=withBranch(frames,'buffer.Frame',level)
 assert.deepEqual(bins.wires.at(-1),['spectrum.Bins','band_test.Bins'])
 validate(bins)
 const excitation={...g,nodes:[...g.nodes,make('excite')],wires:[...g.wires,['complex.Out','excite.In']]}
 const [voice]=branches(excitation,'excite.Out','mycelium.Voices',uid)
 assert.equal(voice.source,'complex.Out');assert(voice.upstream)
 console.log('Passed compatible mapping, explicit typed decoder branches, reuse, and preservation of existing paths.')
}
{
 const {cableMeter}=await import('./dist/cable-meter.js')
 const {reading}=await import('./dist/cable-display.js')
 const cell=(domain,cardinality='voice')=>({v:0,contract:{domain,cardinality}})
 const lane=signal=>({signals:{out:signal},performance:{bus:{Gate:{v:1}}}})
 const tap=(...signals)=>cableMeter({stacks:signals.map(lane)},{key:'out',id:17})
 const a=cell('trigger'),b=cell('trigger'),m=tap(a,b)
 a.v=b.v=1;m.sample();m.sample();b.v=0;m.sample();b.v=1;m.sample()
 a.v=b.v=0;m.sample()
 const packet=m.read()
 assert.equal(packet.rises,3);assert.equal(packet.peak,1);assert.equal(packet.high,0)
 m.sample();assert.equal(m.read().peak,0)
 const stereo=cell('stereo','shared'),s=tap(stereo,stereo)
 stereo.l=-.5;stereo.r=.25;s.sample()
 stereo.l=0;stereo.r=-1;s.sample()
 const data=s.read()
 assert.equal(data.id,17);assert.equal(data.peak,.5);assert.equal(data.right,1)
 assert.equal(data.waveR[(data.start+255)&255],-1)
 assert.match(reading(data),/L -6.0.*R 0.0 dBFS/)
 const p=cell('pitch');p.v=60;const n=tap(p);n.sample()
 assert.equal(reading(n.read()),'C4  ·  MIDI 60')
 const {Ensemble}=await import('./dist/ensemble.js')
 const {bloom}=await import('./dist/sketch.js')
 const {ensureKit}=await import('./dist/kit.js')
 const g=bloom();ensureKit(g)
 g.drums[0].hits=[0]
 const watched=new Ensemble(48000),normal=new Ensemble(48000)
 for(const e of [watched,normal]){e.set(structuredClone(g));e.running=true}
 const part=watched.parts[0],pad=watched.kit[0].part
 part.tap=cableMeter(part,{key:'complex.Out',id:2})
 pad.tap=cableMeter(pad,{key:'note.Trigger',id:3})
 const render=e=>{const l=new Float32Array(2048),r=l.slice();e.render(l,r);return [l,r]}
 assert.deepEqual(render(watched),render(normal))
 assert(part.tap.read().peak>0)
 assert(pad.tap.read().rises>0)
 console.log('Passed pulse capture between reports, stereo peaks, typed displays and transparent main and pad taps.')
}
{
 const {bloom}=await import('./dist/sketch.js')
 const {insertMenu,insertion,moveEnd}=await import('./dist/patch-edit.js')
 const {resolve}=await import('./dist/voices.js')
 const g=bloom(),old=structuredClone(g),uid=t=>t+'_abcde000'
 const i=g.wires.findIndex(w=>w[1]==='filter.In')
 const choices=insertMenu(g,i,uid)
 const filter=choices.filter
 assert(filter.fresh)
 assert.deepEqual(filter.wires.slice(i,i+2),[['complex.Out','filter_abcde000.In'],['filter_abcde000.Out','filter.In']])
 assert(resolve({...g,...filter}).has('filter_abcde000'))
 assert(!choices.reverb)
 assert(choices.resonator)
 const send=g.wires.findIndex(([s])=>s.endsWith('.Stereo'))
 const stereo=insertMenu(g,send,uid)
 assert(stereo.stereofilter&&stereo.syncdelay&&!stereo.filter)
 assert.equal(stereo.stereofilter.n.section,'A')
 const occupied=g.nodes.find(n=>n.t==='filter')
 assert(!insertion(g,i,occupied))
 assert(!insertion(g,3,occupied))
 const loose=make('fold')
 const rack={...g,nodes:g.nodes.concat(loose)}
 const dropped=insertion(rack,i,loose)
 assert(!dropped.fresh)
 assert.equal(dropped.nodes.length,rack.nodes.length)
 assert.equal(dropped.wires[i+1][0],'fold.Out')
 assert.equal(moveEnd(g,i,1,'filter.In'),null)
 assert.throws(()=>moveEnd(g,i,1,'vca.In'),/One cable/)
 assert.throws(()=>moveEnd(g,i,0,'kit.Pair'),/Incompatible/)
 assert.deepEqual(moveEnd(g,i,1,'filter.CV')[i],['complex.Out','filter.CV'])
 assert.deepEqual(moveEnd(g,i,0,'complex.Raw')[i],['complex.Raw','filter.In'])
 assert.deepEqual(g,old)
 console.log('Passed candidate insertion, occupied module rejection, stereo and voice routing, either-end moves and no-op cancellation.')
}
{
 const {bloom}=await import('./dist/sketch.js')
 const {Ensemble}=await import('./dist/ensemble.js')
 const {Publisher,apply}=await import('./dist/updates.js')
 const {arcSpan}=await import('./dist/mod-rings.js')
 assert.deepEqual(arcSpan(.5,-.25,'velocity'),[.5,.25])
 assert.deepEqual(arcSpan(.75,.5,'cv'),[.25,1])
 assert.deepEqual(arcSpan(.5,-.25,'pitch'),[.75,.25])
 const g=bloom(),e=new Ensemble(48000)
 g.mods=[{src:'note.Velocity',dest:'filter.Cutoff',via:'note.Gate',curve:2,depth:-.4}]
 const pub=new Publisher(),work={port:{postMessage(msg){const d=structuredClone(msg);if(d.g)e.set(d.g);else apply(e,d.changes)}}}
 pub.send(work,g);e.running=true
 const block=()=>e.render(new Float32Array(512),new Float32Array(512))
 block()
 const first=e.parts[0],h=e.monitor,state=h.states.filter
 assert(Math.abs(h.modActivity[0]+.4*h.signals['note.Velocity'].v**2)<1e-6)
 g.nodes.find(n=>n.t==='filter').bypass=true
 pub.send(work,g);block()
 assert.equal(first,e.parts[0])
 assert.equal(state,h.states.filter)
 assert.equal(state.dry,1)
 assert(Math.abs(h.signals['filter.Out'].v-h.signals['complex.Out'].v)<1e-8)
 delete g.nodes.find(n=>n.t==='filter').bypass
 pub.send(work,g);block();assert.equal(state.dry,0)
 assert.notEqual(h.signals['filter.Out'].v,h.signals['complex.Out'].v)
 const {withBypass}=await import('./dist/bypass.js')
 const out={contract:{domain:'stereo'}},input={v:.8,contract:{domain:'audio'}}
 const tick=withBypass(()=>{out.l=0;out.r=.15},{n:{t:'reverb',bypass:true},r:{In:input},o:{Out:out},s:{},sr:44100})
 tick();assert.equal(out.l,.8);assert.equal(out.r,.8)
 console.log('Passed signed and bipolar modulation ranges, live curve/depth reporting and continuous dry bypass without retriggering.')
}
{
 const unit=(t,params={},connected=[],sr=48000)=>{
   const d=types[t],p=Object.fromEntries(Object.entries(d.params).map(([k,v])=>[k,v[2]]))
   const r=Object.fromEntries(Object.keys(d.inputs).map(k=>[k,{v:d.defaults?.[k]??0,contract:connected.includes(k)?{domain:d.inputs[k][0]}:undefined}]))
   const o=Object.fromEntries(Object.keys(d.outputs).map(k=>[k,{v:0}]))
   const s={a:0,b:0,c:0,z:0},host={g:{bpm:120},signals:{}}
   const tick=d.prepare({s,p:Object.assign(p,params),r,o,sr,host,n:make(t)})
   return {tick,s,p,r,o}
 }
 const coin=unit('bernoulli',{Chance:1})
 coin.r.In.v=1;coin.tick();assert.equal(coin.o.A.v,1)
 coin.p.Chance=0;coin.tick();assert.equal(coin.o.A.v,1)
 coin.r.In.v=0;coin.tick();assert.equal(coin.o.A.v+coin.o.B.v,0)
 coin.r.In.v=1;coin.tick();assert.equal(coin.o.B.v,1)
 const shift=unit('turing',{Length:5,Change:0},['Clock'])
 const step=()=>{shift.r.Clock.v=1;shift.tick();const v=shift.o.CV.v;shift.r.Clock.v=0;shift.tick();return v}
 const pattern=Array.from({length:5},step)
 assert.deepEqual(pattern,Array.from({length:5},step))
 shift.r.Reset.v=1;shift.tick();shift.r.Reset.v=0
 assert.deepEqual(pattern,Array.from({length:5},step))
 shift.p.Change=1;assert.notDeepEqual(pattern,Array.from({length:5},step))
 const slope=unit('slope',{Rise:1,Fall:2})
 slope.r.Trig.v=1
 for(let i=0;i<53;i++)slope.tick()
 assert(slope.o.EOR.v&&slope.o.Out.v>.9)
 slope.r.Trig.v=0
 for(let i=0;i<98;i++)slope.tick()
 assert(slope.o.EOC.v&&slope.o.Out.v===0)
 slope.r.In.v=.5;for(let i=0;i<40;i++)slope.tick()
 assert.equal(slope.o.Out.v,.5)
 slope.p.Cycle=1
 for(let i=0;i<12;i++)slope.tick()
 assert(slope.o.Out.v>.5)
 const bank=unit('resonator',{Ring:.085,Mix:1})
 bank.r.Strike.v=1
 let early=0,tail=0
 for(let i=0;i<12000;i++){
   bank.tick();bank.r.Strike.v=0
   if(i<2000)early+=bank.o.Out.v**2
   if(i>10000)tail+=bank.o.Out.v**2
 }
 assert(early>1&&tail<early*.000001)
 console.log('Passed seeded looping, clock reset, gate latching, function stages, idle slew, cycling and resonator decay.')
 for(const sr of [44100,48000]){
   for(const Mode of [0,1,2,3,4,5]){
     const f=unit('filter',{Mode,Cutoff:1200,Res:1,Drive:.95,Bias:.33},[],sr)
     let energy=0
     for(let i=0;i<4096;i++){
       f.r.In.v=Math.sin(i*.18);f.r.CV.v=Math.sin(i*.013)*3;f.tick()
       assert(Number.isFinite(f.o.Out.v)&&Math.abs(f.o.Out.v)<3)
       energy+=f.o.Out.v**2
     }
     assert(energy>0)
   }
   for(const t of ['delay','syncdelay']){
     const traces=[]
     for(const Type of [0,1,2]){
       const fx=unit(t,{Type,Age:.82,Mix:1,Time:40,Left:2,Right:2,Feedback:.45},[],sr)
       const samples=new Float32Array(Math.round(sr*.23))
       for(let i=0;i<samples.length;i++){
         fx.r.In.v=i<100?Math.sin(i*.7):0;fx.tick()
         samples[i]=fx.o.Out.v
       }
       assert(samples.every(Number.isFinite)&&samples.some(x=>Math.abs(x)>.001))
       traces.push(samples)
     }
     assert.notDeepEqual(traces[0],traces[1])
     assert.notDeepEqual(traces[1],traces[2])
   }
 }
 console.log('Passed six filter modes at maximum resonance and distinct clean, tape and BBD echoes in both delays at 44.1 and 48 kHz.')
}
{
 const {bloom,copperBells}=await import('./dist/sketch.js')
 const {readDocument,describe}=await import('./dist/recipe.js')
 const {documentOf,fromLegacy,prepare}=await import('./dist/documents.js')
 const {Ensemble}=await import('./dist/ensemble.js')
 const old=bloom(),n=old.nodes.find(n=>n.t==='filter'),echo=old.nodes.find(n=>n.t==='syncdelay')
 for(const k of ['Mode','Drive','Bias'])delete n.p[k]
 delete echo.p.Type;delete echo.p.Age
 const loaded=prepare(bloom(),documentOf(old,'patch')).g
 assert.equal(loaded.nodes.find(n=>n.t==='filter').p.Mode,0)
 assert.equal(loaded.nodes.find(n=>n.t==='syncdelay').p.Type,0)
 const original=copperBells()
 original.nodes.find(n=>n.t==='filter').bypass=true
 const text=describe(original,'patch')
 assert(text.includes('Ladder')&&text.includes('Tape')&&text.includes('.bypass true'))
 const g=prepare(bloom(),readDocument(text)).g
 assert(g.nodes.find(n=>n.t==='filter').bypass)
 assert.equal(g.mods.length,4)
 const e=new Ensemble(48000)
 e.set(prepare(bloom(),fromLegacy(copperBells())).g);e.running=true
 const l=new Float32Array(24000)
 e.render(l,l.slice());assert(l.every(Number.isFinite)&&l.some(x=>Math.abs(x)>.05))
 console.log('Passed legacy tone defaults, named controls and bypass in agent text, and audible Copper Bells project playback.')
}

{
 // Exercise the actual worklet message path in 128-frame render blocks.
 const {bloom}=await import('./dist/sketch.js')
 const {ensureKit}=await import('./dist/kit.js')
 const {seconds}=await import('./dist/rhythm.js')
 const {actual}=await import('./dist/modules.js')
 const {Ensemble}=await import('./dist/ensemble.js')
 const {combineTies}=await import('./dist/music.js')
 const {drawPanel,plotSignal,formatSignal,pitchLabel}=await import('./dist/visual-panels.js')
 const {categories}=await import('./dist/catalog.js')
 const send=(r,data)=>r.port.onmessage({data})
 function rig(g=bloom()){
   ensureKit(g)
   const r=new Rack()
   r.port.postMessage=msg=>r.report=structuredClone(msg)
   send(r,{g});send(r,{mode:0,run:true})
   return r
 }
 const buf=[new Float32Array(128),new Float32Array(128)]
 function step(r,n=8,inputs=[]){
   for(let i=0;i<n;i++)r.process(inputs,[buf])
   return r.report
 }
 for(const sr of [44100,48000]){
   globalThis.sampleRate=sr
   const r=rig()
   send(r,{display:{ids:['env','vca','complex'],probe:'note.Trigger'}})
   const steps=Math.floor(sr*seconds(r.engine.g)/1024)
   let last=0,flashes=0,lit=false
   for(let i=0;i<steps;i++){
     const a=step(r),d=a[13],env=d.panels.env
     assert.equal(d.scope.count,env.attacks)
     assert.equal(d.triggers,env.attacks)
     assert(d.scope.all&&d.scope.count>=last)
     if(d.trigger&&!lit)flashes++
     lit=d.trigger;last=env.attacks
     assert(d.panels.complex.ports.Out.history instanceof Float32Array)
     assert.equal(d.panels.vca.ports.Out.history.length,512)
     if(sr===48000&&i===47){
       const [newest,tail]=env.voices
       assert.equal(newest.stage,'Release')
       assert.equal(newest.lane,1)
       assert(newest.level>.17&&newest.level<.18&&tail.level<.001)
       assert(newest.began>tail.began)
     }
   }
   assert.equal(last,7);assert.equal(flashes,7)
   const saved=r.engine.pos[0]
   send(r,{focusPad:0});send(r,{mode:1,run:true})
   const shadow=step(r)
   assert(!shadow[13].live&&shadow[13].mode===1)
   assert.deepEqual(shadow[13].pads,[]);assert.deepEqual(shadow[9],{})
   assert.equal(r.engine.pos[0],saved)
   send(r,{focusPad:null});send(r,{mode:0,run:false})
   assert.equal(step(r,24)[13].peak,0)
   const left=new Float32Array(128),right=left.slice();right[96]=-.75
   assert.equal(step(r,8,[[left,right]])[13].peak,.75)
   assert.equal(buf[0][96],0);assert.equal(buf[1][96],-.75)
   send(r,{preview:{pitch:61,velocity:.8}})
   const preview=step(r)[13]
   assert(preview.preview&&preview.panels.env.voices.length&&preview.peak>0)
   assert.equal(r.engine.pos[0],saved)
 }
 console.log('Passed Daybreak retriggers and overlapping releases at both sample rates, scratch isolation, stopped meters and stereo previews.')
 {
   const g=bloom(),dest='filter.Cutoff'
   g.mods=[{src:'note.Velocity',dest,depth:.2,curve:1}]
   g.lanes[0].push({dest,points:[[0,.1],[1,.1]],on:true,shape:'Linear'})
   g.wires.push(['env.Env','filter.CV'])
   g.nodes.find(n=>n.t==='filter').p.Amount=.8
   g.drums[0].hits=[0];g.drums[0].steps={0:{chance:0}}
   g.drums[1].hits=[0];g.drums[1].steps={0:{repeat:3}}
   delete g.drumPatterns
   const r=rig(g)
   send(r,{display:{probe:'note.Pitch'}})
   const a=step(r),d=a[13]
   assert.equal(d.scope.voice,0);assert.equal(pitchLabel(59.6),'C4')
   assert.equal(d.baselines[dest],.1)
   assert.equal(a[3][dest],.228);assert.equal(a[12][0],.128)
   assert.equal(d.panels.filter.cut,r.engine.parts[0].stacks[0].states.filter.cut)
   assert(d.panels.filter.cut>1100&&d.panels.filter.cut<1200)
   assert(!d.pads[0].flash&&d.pads[1].flash)
   const later=step(r,48)[13]
   assert.equal(later.pads[0].count,0)
   assert.equal(later.pads[1].count,3)
   console.log('Passed automated modulation origins, smoothed cutoff, pitch rounding, skipped hits and real ratchet counts.')
 }
 {
   const gate={v:0},host={signals:{'note.Gate':gate},familyClock:0,attack:false}
   const n=make('env'),s={a:0,b:0,c:0,z:0},o={Env:{v:0}}
   const p={Attack:10,Decay:50,Sustain:.6,Release:100,Gain:.5}
   const tick=types.env.prepare({s,n,host,r:{Gate:gate},o,p,sr:48000})
   const run=frames=>{for(let i=0;i<frames;i++){host.familyClock++;tick()}}
   run(2048);assert.equal(s.stage,'Idle')
   gate.v=1;run(120);assert.equal(s.stage,'Attack')
   assert(Math.abs(s.progress-.25)<1e-6)
   gate.v=0;run(120);assert.equal(s.stage,'Release')
   assert(Math.abs(s.releaseFrom-.25)<1e-6)
   const from=s.a
   gate.v=1;run(1);assert.equal(s.stage,'Attack');assert.equal(s.attackFrom,from)
   p.Gain=.2;run(4800)
   assert.equal(s.attacks,2);assert.equal(s.stage,'Sustain')
   assert(Math.abs(o.Env.v-.3)<.001)
   host.attack=true;run(1);host.attack=false
   assert.equal(s.attacks,3);assert.equal(s.stage,'Attack');assert.equal(s.c,.2)
   gate.v=0;run(12000);assert.equal(s.stage,'Idle')
   const origins=new Map()
   const tied=combineTies([[15,60,1,1,{id:'a',tie:true,to:'b'}],[16,60,1,1,{id:'b'}]],origins)
   assert.equal(tied.length,1);assert.equal(origins.get('b'),'a')
   const g=bloom()
   g.notes[0]=[[0,60,1,.8,{id:'a',slur:true,to:'b'}],[1,64,2,.8,{id:'b'}]]
   const r=rig(g),d=step(r,64)[13]
   assert.equal(d.triggers,2);assert.equal(d.panels.env.attacks,1)
   assert(d.voices.some(v=>v.gate&&v.id==='b'))
   console.log('Passed gate-relative attack, early release, gain latch, retrigger, sustain, idle, tied identities and slurred note starts.')
 }
 {
   const g=bloom(),modules=Object.values(categories).join(' ').split(' ')
   for(const def of Object.values(types))assert(def.display?.kind,def.name)
   for(const t of modules)if(!g.nodes.some(n=>n.t===t))g.nodes.push(make(t))
   g.wires.push(['complex.Out','buffer.In'],['buffer.Frame','spectrum.Frame'],['complex.Out','stereo.R'])
   const r=rig(g)
   send(r,{display:{probe:'spectrum.Bins'}})
   const a=step(r,16),d=a[13]
   assert.equal(d.scope.data.length,32)
   assert.equal(d.scope.binHz,48000/256)
   assert.match(formatSignal(d.scope),/Hz/)
   assert.deepEqual(d.panels.buffer.ports.Frame.data,d.panels.complex.ports.Out.history.slice(-256))
   const pair=d.panels.stereo.ports.Pair
   assert.equal(pair.peak,0);assert(pair.peakR>0)
   assert(pair.history.every(v=>v===0)&&pair.right.some(Boolean))
   assert.equal(d.panels.spread.values.length,g.settings.voices)
   const check=(...args)=>{for(const v of args)if(typeof v==='number')assert(Number.isFinite(v))}
   const canvas=new Proxy({},{get:(o,k)=>o[k]??check})
   for(const n of g.nodes){
     const def=types[n.t]
     if(def.display.kind==='fixed')continue
     assert(d.panels[n.id],n.t)
     if(n.t==='sampler')continue // Separate interactive waveform renderer.
     const chart={n,d:def,col:def.color,w:245,h:87,c:canvas,grid:check,dot:check,
       line:f=>{for(let i=0;i<=60;i++)check(f(i/60))},clip:true,bpm:g.bpm}
     for(const live of [null,d.panels[n.id]]){
       const p=Object.fromEntries(Object.entries(n.p).map(([k,v])=>[k,actual(def.params[k],live?a[3][n.id+'.'+k]??v:v)]))
       drawPanel({...chart,p,live,signals:live?a[1]:{},trace:live?a[2][n.id]:null,
         phases:live?a[4][n.id]:null,phase:a[0]})
       for(const s of Object.values(live?.ports||{}))plotSignal(chart,s,def.color)
     }
   }
   console.log('Passed catalog display bindings, finite stopped and live plots, right-only stereo, chronological frames and spectrum bins.')
 }
 {
   const g=bloom();ensureKit(g)
   const copy=structuredClone(g),r=rig(g),plain=new Ensemble(sampleRate)
   plain.set(copy);plain.running=true
   const left=new Float32Array(128),right=left.slice()
   for(const probe of ['complex.Out','note.Gate','note.Trigger','vca.Out']){
     send(r,{display:{probe}})
     for(let i=0;i<16;i++){
       step(r,1);plain.render(left,right)
       assert.deepEqual(buf[0],left);assert.deepEqual(buf[1],right)
     }
   }
   console.log('Passed sample-for-sample agreement between monitored and unmonitored Daybreak playback.')
 }
}
{
 const {RenderLoad}=await import('./dist/usage.js')
 let ms=0
 const meter=new RenderLoad(()=>ms)
 for(let i=0;i<250;i++){
   meter.begin();ms+=1;meter.end(128,48000);ms+=2
 }
 assert.equal(meter.value,37.5)
 const unsupported=new RenderLoad(null)
 unsupported.begin();unsupported.end(128,48000)
 assert.equal(unsupported.value,null)
 console.log('Passed audio budget calculation and missing timer fallback.')
}
{
 const {bloom}=await import('./dist/sketch.js')
 const {ensureKit}=await import('./dist/kit.js')
 const {placePattern,removeBar}=await import('./dist/pattern-strip.js')
 const {recovery,scratchKey}=await import('./dist/recovery.js')
 const {patchOf}=await import('./dist/documents.js')
 const g=bloom();ensureKit(g)
 g.drums[0].hits=[0]
 placePattern(g,5,1,false)
 assert.equal(g.bars,6);assert.deepEqual(g.drumPatterns.order,[1,0,0,0,0,0])
 placePattern(g,5,1,true);placePattern(g,5,0,false)
 assert.equal(g.bars,6)
 placePattern(g,5,0,true)
 assert.equal(g.bars,1);assert.equal(g.notes[0].length,7)
 placePattern(g,2,1,true);placePattern(g,3,1,false)
 assert.deepEqual(g.patterns.order.slice(0,4),[1,0,0,1])
 g.loop=[2,4];removeBar(g,1)
 assert.deepEqual(g.loop,[1,3]);assert.equal(g.bars,3)
 assert.deepEqual(g.drumPatterns.order.slice(0,3),[1,1,0])
 assert.equal(g.notes[0].length,14)
 placePattern(g,2,0,false);assert.deepEqual(g.loop,[1,2])
 placePattern(g,1,0,true);assert.equal(g.bars,1);assert(!g.loop)
 assert.deepEqual(g.drumPatterns.bank[1][0].hits,[0])
 placePattern(g,1,1,false)
 const store=new Map(),warnings=[]
 const storage=()=>({getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)})
 const create=()=>recovery(()=>({g,alternate:patchOf(g),bank:'B'}),msg=>warnings.push(msg),storage)
 const s=create();s.baseline()
 g.projectName='Recovery';g.mods[0].depth=.27
 s.schedule();s.flush()
 const copy=create().read()
 assert.equal(copy.g.projectName,'Recovery');assert.equal(copy.g.mods[0].depth,.27)
 assert.equal(copy.g.bars,2);assert.equal(copy.g.notes[0].length,14)
 assert.equal(copy.bank,'B');assert(copy.alternate)
 assert.deepEqual(copy.g.drumPatterns,g.drumPatterns)
 assert.equal(warnings.length,0)
 store.set(scratchKey,'bad')
 const broken=create();broken.read();broken.flush()
 assert.equal(store.get(scratchKey),'bad');assert.equal(warnings.length,1)
 console.log('Passed independent pattern clearing, loop trimming, bar removal, reusable banks and local project recovery.')
}
{
 const {scopePanel}=await import('./dist/scope-ui.js')
 const detail=t=>scopePanel(make(t),{wires:[]},new Set(),3,()=> '')
 for(const t of Object.keys(types)){
   const html=detail(t)
   assert.match(html,/scopeDescription/)
   assert.doesNotMatch(html,/canvas|data-panel|data-knob|param\./)
 }
 assert.match(detail('env'),/scope.contour/)
 assert.match(detail('complex'),/scope.count/)
 assert.doesNotMatch(detail('busclock'),/scopeSettings/)
 assert.match(detail('voiceselect'),/scope.method/)
 console.log('Passed compact module descriptions and conditional voice options.')
}
{
 const {bloom}=await import('./dist/sketch.js')
 const {ensureKit}=await import('./dist/kit.js')
 const {sequence,resetSequence,playbackSequence,placePattern}=await import('./dist/pattern-strip.js')
 const {Publisher}=await import('./dist/updates.js')
 const g=bloom();ensureKit(g);g.bpm=240;g.notes[0]=[[0,60,1,.8]];g.drums[0].hits=[0]
 placePattern(g,1,1,false);placePattern(g,1,1,true);placePattern(g,2,1,false);g.loop=[0,3]
 const original=JSON.stringify(g)
 const r=new Rack(),pub=new Publisher(),work={port:{postMessage:data=>r.port.onmessage({data:structuredClone(data)})}},send=()=>pub.send(work,playbackSequence(g))
 send();work.port.postMessage({mode:0,run:true})
 const e=r.engine,play=n=>e.render(new Float32Array(n),new Float32Array(n))
 play(60000);assert.equal(e.bar,1)
 const pos=e.pos[0];sequence.isolate=true;sequence.bar=1;send();assert.equal(e.pos[0],pos)
 const hits=e.kit[0].strikes
 for(let j=0;j<8;j++){play(12000);assert.equal(e.bar,1)}
 assert.equal(e.kit[0].strikes,hits+2)
 sequence.bar=2;send();play(24000);assert.equal(e.bar,2)
 resetSequence();send();assert.deepEqual(e.g.loop,[0,3]);play(30000);assert.equal(e.bar,0)
 assert.equal(JSON.stringify(g),original)
 console.log('Passed bar isolation, phase, drum repeats, switching and range restoration')
}
{
 const {bloom,normalSend,insertEffect,bridgeEffect,hasLocalMix,addChannel,boundary,verify}=await import('./dist/sketch.js')
 const {padPatch}=await import('./dist/kit.js')
 const {make}=await import('./dist/modules.js')
 const {ribbons}=await import('./dist/cables.js')
 const song=bloom(),pad=padPatch(),bus=padPatch('sum')
 const {ensureKit}=await import('./dist/kit.js')
 ensureKit(song);song.kit.bus.wires=song.kit.bus.wires.filter(([,t])=>t!=='strips.Main');ensureKit(song);ensureKit(song)
 assert.deepEqual(song.kit.bus.wires.filter(([,t])=>t==='strips.Main'),[['kit.Pair','strips.Main']])
 assert.equal(normalSend(song,'A'),true)
 assert.equal(hasLocalMix(pad),false)
 assert.equal(ribbons(pad.wires).size,4)
 assert.equal(ribbons(pad.wires.slice(0,-2)).size,3)
 assert.equal(ribbons([['note.Gate','x.Gate'],['note.Trigger','x.Trigger'],['note.Pitch','y.Pitch'],['note.Velocity','x.CV']]).size,0)
 for(const rack of [song,pad,bus]){
   const original=rack.wires.find(w=>w[1]==='strips.Main')
   const fx=make('chorus','test')
   assert(insertEffect(rack,fx));rack.nodes.push(fx)
   assert.deepEqual(bridgeEffect(rack,fx),original)
   assert(!insertEffect(rack,make('osc')))
   assert(!insertEffect(rack,make('delay','monoOnly')))
   addChannel(rack,null,'test.Out')
   assert(hasLocalMix(rack));assert(!bridgeEffect(rack,fx));assert(!insertEffect(rack,make('reverb')))
 }
 verify(song)
 const src=boundary(song,'A','sendin')
 song.wires.find(w=>w[1]===src.id+'.Main')[0]='kit.Pair'
 assert(!normalSend(song,'A'));verify(song)
 console.log('Passed rack insertion and removal, ambiguous paths, legacy send routing, local mixers and ribbon membership')
}
{
 const {rackOrder,reorder}=await import('./dist/rack-layout.js')
 const {bloom,boundary,strips}=await import('./dist/sketch.js')
 const {make}=await import('./dist/modules.js')
 const {describe,readDocument}=await import('./dist/recipe.js')
 const {pianoNav}=await import('./dist/piano-roll.js')
 const g=bloom(),src=boundary(g,'A','sendin'),dst=boundary(g,'A','sendout')
 const fx=g.nodes.find(n=>n.t==='syncdelay'),lfo=make('lfo')
 lfo.section='A';g.nodes.push(lfo)
 const order=()=>rackOrder([fx,lfo],g.wires,src,dst)
 assert.deepEqual(order(),[src,fx,dst,lfo])
 const wires=structuredClone(g.wires),nodes=g.nodes.slice()
 reorder(g.nodes,order(),dst,lfo,true)
 assert.deepEqual(order(),[src,fx,lfo,dst])
 reorder(g.nodes,order(),src,fx,true)
 assert.deepEqual(order(),[fx,src,lfo,dst])
 assert.deepEqual(g.nodes,nodes);assert.deepEqual(g.wires,wires)
 const main=strips(g),vca=g.nodes.find(n=>n.t==='vca')
 assert.deepEqual(rackOrder([vca,lfo],wires,null,main),[vca,main,lfo])
 const patch=readDocument(describe(g,'patch')).patch
 assert.equal(boundary(patch,'A','sendout').rackSlot,3)
 const nav=pianoNav(g,'')
 assert(!/Score|Generate/.test(nav)&&nav.includes('Drums')&&nav.includes('Piano roll'))
 console.log('Passed inline terminal placement, reordering, patch round trip and Sequence navigation')
}
{
 const {bloom}=await import('./dist/sketch.js')
 const {resizeSong}=await import('./dist/patterns.js')
 const {ensureKit}=await import('./dist/kit.js')
 const {describe,readDocument}=await import('./dist/recipe.js')
 const {prepare}=await import('./dist/documents.js')
 const {laneValue,prepareLane,recordPoint,repeatRange,pasteRange,copyRange,checkMotion}=await import('./dist/automation.js')
 const {ensureLane}=await import('./dist/automation-ui.js')
 const {Ensemble}=await import('./dist/ensemble.js')
 const a=bloom();ensureKit(a)
 const legacy={shape:'Linear',points:[[0,0],[.5,1],[1,0]],dest:'filter.Cutoff',on:true}
 a.lanes[0]=[legacy];a.lanes[1]=[{...structuredClone(legacy),points:[[0,.33],[1,.33]]}]
 resizeSong(a,4)
 assert.equal(laneValue(legacy,8/64,64),1)
 assert.equal(laneValue(legacy,24/64,64),0)
 prepareLane(legacy,64);repeatRange(legacy,64,0,16)
 assert.equal(laneValue(legacy,24/64,64),1)
 recordPoint(legacy,64,40,.8)
 assert.equal(laneValue(legacy,8/64,64),.8)
 assert(pasteRange(legacy,64,16,copyRange(legacy,64,0,16)))
 recordPoint(legacy,64,24,.15)
 assert.equal(laneValue(legacy,24/64,64),.15)
 assert.equal(laneValue(legacy,40/64,64),.8)
 legacy.motion.range=[.2,.8]
 assert(Math.abs(laneValue(legacy,8/64,64)-.68)<1e-6)
 a.nodes.find(n=>n.t==="sendout").rackSlot=2
 const pad=ensureLane(a.kit.pads[0].patch,0,'sampler.Gain',64)
 recordPoint(pad,64,8,.45)
 const bus=ensureLane(a.kit.bus,0,'strips.MainPan',64)
 recordPoint(bus,64,8,.6)
 const b=prepare(bloom(),readDocument(describe(a,'project'))).g
 assert.equal(b.nodes.find(n=>n.t==="sendout").rackSlot,2)
 assert.deepEqual(b.lanes,a.lanes)
 assert.deepEqual(b.kit.pads[0].patch.lanes,a.kit.pads[0].patch.lanes)
 assert(checkMotion(legacy.motion))
 assert(!checkMotion({...legacy.motion,range:[.9,.2]}))
 assert(!checkMotion({span:32,repeat:{start:0,size:0,variants:{},points:[[0,0],[1,1]]}}))
 const e=new Ensemble(48000)
 e.set(b);e.running=true
 function read(bar,mode=0){
   e.mode=mode;e.bar=bar;e.pos[mode]=.5
   e.render(new Float32Array(1),new Float32Array(1))
   return e.parts[0].stacks[0].baselines['filter.Cutoff']
 }
 assert(Math.abs(read(0)-.68)<1e-5)
 assert(Math.abs(read(1)-.29)<1e-5)
 assert(Math.abs(read(0,1)-.33)<1e-5)
 repeatRange(legacy,64,0,16)
 assert.equal(laneValue(legacy,24/64,64),.2)
 assert.deepEqual(legacy.motion.repeat.variants[1][1],[.5,.15,1])
 console.log('Passed musical-time automation, linked and detached copies, ranges, project text, pad and scratch playback.')
}
{
 const {copyRange,pasteRange,laneValue,repeatRange,recordPoint}=await import('./dist/automation.js')
 const l={shape:'Linear',points:[[0,0],[.5,1],[1,.3]],motion:{span:32}}
 const src=copyRange(l,32,0,16)
 assert(pasteRange(l,32,16,src))
 assert(Math.abs(laneValue(l,.25)-.5)<1e-6)
 assert.equal(laneValue(l,.75),.5)
 repeatRange(l,32,0,16)
 pasteRange(l,32,16,src)
 recordPoint(l,32,16,.6)
 assert.equal(laneValue(l,0),0)
 assert.equal(laneValue(l,.5),.6)
 console.log('Passed independent duplication at adjacent automation boundaries')
}
{
 const {checkMotion,repeatRange}=await import('./dist/automation.js')
 const short={points:[[0,0],[1,1]],shape:'Linear'}
 repeatRange(short,1,.8,1)
 assert(checkMotion(short.motion))
}

{
 const {blankRack,prepare}=await import('./dist/documents.js')
 const {describe,readDocument}=await import('./dist/recipe.js')
 const {Ensemble}=await import('./dist/ensemble.js')
 const {sequencing,validateSequence}=await import('./dist/sequencing.js')
 const graph=blankRack()
 for(const key of Object.keys(sequencing))graph.nodes.push(make(key))
 graph.nodes.push(make('collect'))
 const find=k=>graph.nodes.find(n=>n.id===k)
 graph.settings.unison=2;graph.settings.sleep=true
 graph.notes[0]=[[0,64,8,.6],[0,60,8,.4]]
 find('arp').seq.order='Chord'
 find('cartesian').seq.size=8
 find('stepseq').seq.length=3
 find('stepseq').seq.pitch[1]=7
 find('seqswitch').seq.kind='stereo'
 graph.wires.push(['note.Pitch','collect.In'],['collect.Out','arp.Notes'],['arp.Event','allocator.In'],['divider.P4','cvseq.Clock'])
 const doc=readDocument(describe(graph,'patch'))
 const restored=prepare(blankRack(),doc).g
 assert.deepEqual(restored.nodes.find(n=>n.t==='cartesian').seq,find('cartesian').seq)
 assert.throws(()=>validateSequence({...find('stepseq'),seq:{...find('stepseq').seq,length:33}}))
 const e=new Ensemble(8000);e.running=true;e.set(graph)
 const play=n=>e.render(new Float32Array(n),new Float32Array(n))
 play(1)
 const voices=e.parts[0].stacks,sig=voices[0].signals,v=key=>sig[key].v
 assert.equal(v('collect.Out'),2)
 assert.equal(v('busclock.Reset'),1)
 assert.deepEqual(voices.slice(0,4).map(h=>h.signals['allocator.Pitch'].v),[60,60,64,64])
 assert.ok(Math.abs(v('allocator.Velocity')-.4)<.001)
 assert.equal(v('stepseq.Trigger'),1)
 play(750)
 assert.equal(v('allocator.Gate'),0)
 play(250)
 assert.equal(v('stepseq.Pitch'),67)
 assert.equal(v('cvseq.Index'),0)
 assert.equal(v('cartesian.X'),1)
 assert.equal(v('cartesian.Y'),0)
 play(3000)
 assert.equal(v('cartesian.Y'),1)
 assert.equal(v('cvseq.Index'),2)
 play(12001)
 assert.equal(v('stepseq.Index'),1)
 console.log('Passed sequencer transport, chord allocation, unison, release, external division, independent XY and rack text.')
}
{
 const {signature}=await import('./dist/voices.js')
 // Small deterministic transport fixture for socket behavior.
 function testCell(t,options={},ports={}){
   const n=make(t)
   Object.assign(n.seq,options)
   const d=signature(n,types[t])
   const cells=table=>Object.fromEntries(Object.keys(table).map(k=>[k,{v:0}]))
   const r=cells(d.inputs),o=cells(d.outputs),s={b:0,z:0}
   for(const [k,domain] of Object.entries(ports))r[k].contract={domain}
   const p=Object.fromEntries(Object.entries(d.params).map(([k,v])=>[k,v[2]]))
   const c={running:true,epoch:0,loop:0,unit:100,bar:16,beat:4,turn:0}
   const tick=d.prepare({n,r,o,s,p,sr:800,host:{},family:{transport:c}})
   return {r,o,p,c,at(t){c.time=c.straight=t;c.phase=t/16;tick()}}
 }
 const sw=testCell('seqswitch',{kind:'stereo',count:2},{Address:'cv'})
 sw.p.Fade=0
 Object.assign(sw.r.In1,{l:.3,r:-.1,v:.1})
 Object.assign(sw.r.In2,{l:-.4,r:.6,v:.1})
 sw.at(0);assert.equal(sw.o.Out.l,.3)
 sw.r.Address.v=1;sw.at(.25);assert.equal(sw.o.Out.r,.6)
 const rev=testCell('seqswitch',{kind:'gate',reverse:true,count:3},{Address:'integer'})
 rev.r.In.v=1;rev.r.Address.v=5;rev.at(0)
 assert.equal(rev.o.Out3.v,1);assert.equal(rev.o.Out1.v,0)
 const scan=testCell('cvseq',{length:64},{Address:'cv'})
 scan.at(0);scan.r.Address.v=1;scan.at(.02);assert.equal(scan.o.Index.v,63)
 const cv=testCell('cvseq',{length:2,cv:[-1,1],curve:[0,1]})
 cv.at(0);assert.equal(cv.o.Out.v,-1);cv.at(1);cv.at(1.5);assert.equal(cv.o.Out.v,0)
 const grid=testCell('cartesian',{size:8},{XAddr:'cv',YAddr:'integer'})
 grid.r.XAddr.v=1;grid.r.YAddr.v=6;grid.at(0)
 assert.equal(grid.o.Index.v,55)
 const one=testCell('stepseq',{mode:'One-shot',length:2},{Run:'gate'})
 one.at(0);assert.equal(one.o.Gate.v,0)
 one.r.Run.v=1;one.at(.4);assert.equal(one.o.Trigger.v,1)
 one.r.Run.v=0;one.at(1.4);assert.equal(one.o.Index.v,1)
 one.at(2.4);assert.equal(one.o.Gate.v,0)
 one.r.Run.v=1;one.at(2.5);assert.equal(one.o.Trigger.v,1)
 const phrase=testCell('stepseq',{length:5,gate:[1,2,3,1,0],ratchet:[1,1,1,2,1]})
 phrase.at(0);phrase.at(.9);assert.equal(phrase.o.Gate.v,1)
 phrase.at(1);assert.equal(phrase.o.Trigger.v,0)
 phrase.at(2);assert.equal(phrase.o.Index.v,3)
 phrase.at(2.5);assert.equal(phrase.o.Trigger.v,1)
 phrase.at(3);assert.equal(phrase.o.Gate.v,0)
 const subdiv=testCell('divider')
 for(let i=0;i<=32;i++){
   subdiv.at(i*.25)
   assert.equal(subdiv.o.P1.v,1);assert.equal(subdiv.o.P5.v,+(i%12===0))
 }
 const looping=testCell('stepseq',{length:3,loop:true})
 looping.at(0);looping.at(1);looping.c.loop++;looping.c.turn++;looping.at(16)
 assert.equal(looping.o.Index.v,0)
 console.log('Passed stereo and reverse switching, CV interpolation and scan, Cartesian addressing, one-shot, tie, skip, ratchets, ratios and loop reset.')
}
{
 const {blankRack,prepare}=await import('./dist/documents.js')
 const {readDocument}=await import('./dist/recipe.js')
 const {Ensemble}=await import('./dist/ensemble.js')
 const g=blankRack()
 g.settings.sleep=true
 g.settings.voices=2
 for(const key of ['stepseq','allocator','osc','env','vca'])g.nodes.push(make(key))
 g.wires.push(['stepseq.Event','allocator.In'],['allocator.Pitch','osc.Pitch'],['allocator.Gate','env.Gate'],['osc.Out','vca.In'],['env.Env','vca.CV'],['vca.Out','strips.Main'])
 const e=new Ensemble(16000)
 e.set(g);e.running=true
 const audio=new Float32Array(2100)
 e.render(audio,audio.slice())
 assert.ok(audio.some(x=>Math.abs(x)>.01)&&audio.every(Number.isFinite))
 const [a,b]=e.parts[0].stacks
 assert.equal(a.states.env.stage,'Release')
 assert.ok(b.signals['env.Env'].v>0)
 assert.equal(b.states.stepseq,undefined)
 assert.equal(a.signals['stepseq.Event'],b.signals['stepseq.Event'])
 assert.throws(()=>validate({...g,wires:[...g.wires,['note.Pitch','stepseq.Root']]}),/shared signal/)
 const text='Voltaflora patch 1 "Test"\nAdd stepseq\nConfigure stepseq.seq {"length":3,"pitch":[0,4,7]}'
 const seq=prepare(blankRack(),readDocument(text)).g.nodes.find(n=>n.t==='stepseq').seq
 assert.equal(seq.pitch[2],7)
 assert.equal(seq.pitch.length,32)
 assert.throws(()=>readDocument(text.replace('0,4,7','0,4,700')))
 console.log('Passed generated audio through the mixer, overlapping envelope tails, shared input enforcement and compact lane imports.')
}
