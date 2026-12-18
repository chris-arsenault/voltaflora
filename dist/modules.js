import {filterParams,filterPlot,filterDescription,delayParams} from './tone.js'
import {rackInstruments} from './rack-instruments.js'
import {percussion} from './percussion.js'
import {stereoFx} from './stereo-fx.js'
import {busTypes} from './summer.js'
import {extensions} from './extensions.js'
import {domains,compatible,contract} from './bindings.js'
import {signature,resolve,voiceModules,dependencies} from './voices.js'
import {instruments,initial,lfo} from './synthesis.js'
import {expressionPorts,noteInput} from './expression.js'
import {checkRoute,register} from './bindings.js'
import {kernels} from './kernels.js'
import {terrain} from './terrain.js'
import {norm} from './values.js'
export * from './values.js'
// Input signatures are sets of accepted wire types. Units and transfer functions
// belong to parameters. All continuous signals run at the sample rate.
export const continuous=['audio','cv','pitch','gate','trigger','velocity']
const sig=continuous, gate=['trigger','gate'],note=['pitch'],u=(v=.5)=>[0,1,v,'%']

export const colors=['#8ce4b4','#c3a1ff','#ffae78','#ffda78','#83d7ed','#fc96b6']
const define=(name,color,inputs,outputs,params,description)=>({name,color:colors[color],inputs,outputs,params,description})
// Explicit selector for patches with different clip and generated signal paths.
function selector(key,domain,accepted,fallback){
 return {...define(key+' Select',3,{Clip:accepted,Gen:accepted},{Out:domain},{},
 'Pass Clip during sequence or scratch playback, Gen during generative playback.'),
 defaults:{Clip:fallback,Gen:fallback},
 prepare:({host,r,o})=>()=>{o.Out.v=host.edit?r.Clip.v:r.Gen.v}}
}
import {bodies} from './bodies.js'
import {harmonics} from './harmonics.js'
const definitions={
 ...bodies,...harmonics,
 ...rackInstruments,...percussion,
 pitchselect:selector('Pitch','pitch',note,48),
 gateselect:selector('Gate','gate',gate,0),
 cvselect:selector('CV','cv',['cv','velocity'],1),
 ...stereoFx,...extensions,...busTypes,...voiceModules,...instruments,terrain,
 eu:define('Euclidean',0,{}, {Pulse:'trigger',Gate:'gate'}, {Steps:[1,16,16,'',1],Hits:[1,16,9,'',1],Shift:[0,15,0,'',1]},'Distribute pulses across a bar. Clocked in sync with transport.'),
 chaos:define('Chaos',1,{}, {X:'cv',Y:'cv'}, {Rate:[.1,12,2.8,'Hz'],Orbit:[23,48,29,'',0]},'Lorenz attractor with two correlated control outputs.'),
 hold:define('Sample & Hold',2,{Signal:sig,Trig:gate},{Out:'cv'},{Scale:u(.65),Glide:[0,500,12,'ms']},'Capture an input on rising edges. Glide between values.'),
 quant:define('Quantizer',3,{CV:sig},{Pitch:'pitch'},{Root:[0,11,0,'root',1],Octave:[1,6,2,'',1],Scale:[0,3,1,'scale',1]},'Snap bipolar input to a scale. Outputs MIDI note numbers.'),
 osc:define('Oscillator',0,{Pitch:note,FM:sig},{Out:'audio'}, {Wave:[0,3,1,'wave',1],Tune:[-24,24,0,'st',1],Fine:[-100,100,3,'ct']},'Audio oscillator. Unpatched Pitch defaults to C3. FM spans one octave.'),
 env:define('Envelope',4,{Gate:gate},{Env:'cv'}, {Attack:[1,400,4,'ms'],Decay:[10,1000,175,'ms'],Sustain:u(.34),Release:[5,1000,100,'ms'],Gain:u(1)},'Gate-controlled ADSR. Gain is sampled at the rising edge. To control level with velocity, set Gain to zero and map Velocity at full depth.'),
 fold:define('Wavefolder',2,{In:sig},{Out:'audio'},{Drive:[1,12,2.1,'×'],Mix:u(.39)},'Fold the signal back on itself to introduce harmonics.'),
 filter:{...define('Filter',1,{In:sig,CV:sig},{Out:'audio',High:'audio',Band:'audio',Notch:'audio'},{...filterParams,Amount:u(.68)},filterDescription),render:filterPlot},
 delay:define('Delay',4,{In:sig},{Out:'audio'},{Time:[10,900,345,'ms'],Feedback:u(.39),Mix:u(.24),...delayParams},'Free-time delay with clean, tape and bucket-brigade heads. Age controls wobble and bandwidth loss on colored heads.'),
 out:define('Stereo tap',0,{In:sig,Gain:sig},{Pair:'stereo'},{Level:u(.67),Pan:[-1,1,0,'pan']},'Pan and scale a signal before sending it to a stereo input.'),
 vca:define('VCA',5,{In:sig,CV:sig},{Out:'audio'},{Level:u(1)},'Multiply a signal by a control signal.'),
 mix:define('Signal mix',3,{A:sig,B:sig,C:sig},{Out:'audio'},{A:u(.5),B:u(.5),C:u(.5)},'Combine three audio or control signals.'),
 lfo:define('Draw LFO',1,{Reset:gate,Sync:gate},{Out:'cv'},{Rate:[.02,20,1,'Hz',0,'log'],Depth:u(1)},'Draw a repeating waveform. A rising edge on Reset or Sync restarts the cycle.'),
 noise:define('Noise',4,{},{Out:'audio'},{Level:u(.5)},'White noise generator.'),
 cmp:define('Comparator',2,{In:sig},{Gate:'gate'},{Threshold:[-1,1,0,'']},'Generate a gate when the signal exceeds the threshold.'),
 clip:define('Clip',5,{},{Pitch:'pitch',Gate:'gate',Velocity:'velocity',Kick:'trigger',Snare:'trigger',Hat:'trigger'},{Transpose:[-24,24,0,'st',1]},'Notes and drum triggers from the active editor.'),
 scope:define('Oscilloscope',4,{In:sig},{Thru:'audio'},{Zoom:[.1,8,1,'×']},'Monitor a live stream without affecting its level. Zoom is display-only.'),
 map:define('Scale & Bias',3,{In:sig},{Out:'cv'},{Scale:[-4,4,1,'×'],Bias:[-2,2,0,'']},'Scale and offset any continuous stream.')
}
for(const [key,d] of Object.entries(definitions))if(!d.prepare)d.prepare=kernels[key]
definitions.lfo.prepare=lfo
definitions.lfo.name='Orbit LFO'
definitions.osc.pitched=true
definitions.osc.defaults={Pitch:48}
definitions.out.defaults={Gain:1}
definitions.vca.defaults={CV:1}
export const generatorTypes=noteInput.inputs
import {bindDisplays} from './visual-spec.js'
bindDisplays(definitions)
export const types=register(definitions)
export function make(t,id=t){let p={};for(let [k,d] of Object.entries(types[t].params))p[k]=norm(d,d[2]);return {t,id,p,scope:'auto',...initial(t),curve:Array.from({length:33},(_,i)=>Math.sin(i*Math.PI/16))}}
export function factory(){
 let nodes='eu chaos hold quant osc env fold filter delay out'.split(' ').map(t=>make(t))
 return {generator:{pitch:'quant.Pitch',gate:'eu.Gate'},name:'Acid Bloom',bpm:124,volume:.65,nodes,
 wires:['note.Gate env.Gate','eu.Pulse hold.Trig','chaos.X hold.Signal','hold.Out quant.CV','note.Pitch osc.Pitch','osc.Out fold.In','env.Env filter.CV','fold.Out filter.In','filter.Out delay.In','delay.Out out.In','env.Env out.Gain'].map(s=>s.split(' ')),
 mods:[{src:'chaos.Y',dest:'fold.Drive',depth:.12,curve:1}],
 lanes:[[{dest:'filter.Cutoff',points:[[0,.33],[.36,.58],[.7,.4],[1,.33]],shape:'Smooth',on:false}],[]],
 notes:[ [0,3,7,10,12,7,3,7].map((x,i)=>[2*i,36+x,2,.8]),[0,3,7,10,12,7].map((x,i)=>[[0,3,6,8,11,14][i],36+x,2,.8]) ],
 drums:[0,0,0],clip:false,groups:[]}
}
import {lanePorts,allLanes} from './lane-signals.js'
function external(g){
 const ports=lanePorts(g.drums?.length??0)
 for(const k of [...g.wires.map(w=>w[0]),...g.mods.flatMap(m=>[m.src,m.via]),...[g.generator,...g.generators||[]].flatMap(v=>Object.values(v||{}))])if(Object.hasOwn(allLanes,k))ports[k]=allLanes[k]
 return ports
}
export function ports(g,side){return {...(side==='outputs'?{...expressionPorts,...external(g)}:{}),...Object.fromEntries(g.nodes.flatMap(n=>Object.entries(signature(n,types[n.t])[side]).map(([k,v])=>[n.id+'.'+k,v])))}}
export function validate(g){
 const outs=ports(g,'outputs'),ins=ports(g,'inputs'),params=ports(g,'params'),seen=new Set()
 for(const gen of [g.generator,...g.generators||[]])for(const [key,source] of Object.entries(gen||{})){
   if(!Object.hasOwn(generatorTypes,key)||typeof source!=='string'||source.startsWith('note.')||!generatorTypes[key].includes(outs[source]))throw Error('Invalid generator '+key)
 }
 for(const [a,b] of g.wires){
 const from=g.nodes.find(n=>n.id===a.split('.')[0]),to=g.nodes.find(n=>n.id===b.split('.')[0])
 const required=types[to?.t]?.requires?.[b.split('.')[1]]
 if(!ins[b]||!outs[a]||!compatible(contract(outs[a],null,undefined,types[from?.t]?.formats?.[a.split('.')[1]]),ins[b],required))throw Error('Incompatible sockets. '+(outs[a]||'?')+' → '+(ins[b]?.join(' / ')||'?'))
 if(seen.has(b))throw Error('One cable per input. Use a mixer to combine signals.')
 seen.add(b)}
 for(const m of g.mods){
   if(!Object.hasOwn(outs,m.src)||!Object.hasOwn(params,m.dest))throw Error('Missing modulation binding')
   if(m.via&&!Object.hasOwn(outs,m.via))throw Error('Missing depth source')
   if(domains[outs[m.src]].structured||domains[outs[m.via]]?.structured)throw Error('Use a decoder before mapping structured data.')
   checkRoute(m)
 }
 resolve(g)
 for(const l of g.lanes.flat())if(!params[l.dest])throw Error('Missing automation target')
}
import {layout} from './graph.js'
export const order=g=>layout(g).nodes

export function pollen(){
  const g=factory()
  g.name='Pollen Drift'
  g.clip=true
  g.bpm=108
  g.nodes[4]=make('terrain')
  g.wires=g.wires.map(pair=>pair.map(k=>k.replace('osc.','terrain.')))
  g.notes[0]=[
    [0,36,2,.45,{slur:true}],[2,43,2,.9,{accent:true}],
    [4,48,2,.63,{staccato:true}],[6,39,2,.37,{staccato:true}],
    [8,46,2,.97,{accent:true,slur:true}],[10,43,2,.53,{slur:true}],
    [12,41,2,.4],[14,39,2,.79,{staccato:true}]
  ]
  g.mods=[
    {src:'note.Pitch',dest:'terrain.Tilt',center:42,span:12,depth:.36,curve:1},
    {src:'note.Velocity',dest:'terrain.Relief',depth:.48,curve:2},
    {src:'note.Accent',dest:'filter.Cutoff',depth:.22,curve:1},
    {src:'note.Slur',dest:'terrain.Radius',depth:.29,curve:1},
    {src:'note.Staccato',dest:'delay.Mix',depth:.32,curve:1},
    {src:'chaos.Y',dest:'fold.Drive',depth:.12,curve:1}
  ]
  return g
}
