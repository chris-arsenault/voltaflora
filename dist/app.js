import {labels as toneLabels} from './tone.js'
import {percent,ringMarkup,drawRange,motion,routeOverlay} from './mod-rings.js'
import {insertion,insertMenu,moveEnd} from './patch-edit.js'
import {canBypass} from './bypass.js'
import {confirmLoad} from './load-confirm.js'
import {rackOrder,reorder} from './rack-layout.js'
import {cablePath,nearestJack,fanOut,ribbons} from './cables.js'
import {branches,withBranch,targets as modulationTargets} from './cable-map.js'
import {displayMeter} from './cable-display.js'
import {bindHints,drawHint,help} from './hints.js'
import {swingControl,bindSwing} from './swing-ui.js'
import {initLocks,lockDefaults} from './validation.js'
import {expand} from './patterns.js'
import {divisions as delayTimes,stereoFx} from './stereo-fx.js'
import {faderPosition,faderLabel} from './values.js'
import {bloom,mixer,strips,boundary,insertEffect,bridgeEffect,normalSend,hasLocalMix,sendLinks,reconnect,sends,addSend,addChannel,removeChannel} from './sketch.js'
const folded=new Set()
let addTo='main',meters={}
const bevel='<svg width="0" height="0" style="position:absolute"><defs><linearGradient id="face" x2="0" y2="1"><stop stop-color="#53585b"/><stop offset="1" stop-color="#222528"/></linearGradient><linearGradient id="bevel" x2="0" y2="1"><stop stop-color="#767c80"/><stop offset=".42" stop-color="#383c3e"/><stop offset="1" stop-color="#101315"/></linearGradient></defs></svg>'
import {compare} from './mix-ui.js'
import {sequence,playbackSequence} from './pattern-strip.js'
import {openPiano,desk,leaveDesk,rewindDesk,deskFrame,deskKeys,isAutomation,showAutomation} from './desk.js'
import {anchorAutomation,recordPoint} from './automation.js'
import {ensureLane,writing,automationArc,disarm} from './automation-ui.js'
import {Publisher} from './updates.js'
const publisher=new Publisher()
import {layout} from './graph.js'
import {identity,duration,q,unit} from './music.js'
let elapsed=0,peaks=[],perVoice=[]
function clipPos(){return mode?phase:(((g.offset||g.repeats?elapsed%duration(g)-(g.offset||0):elapsed)%g.bars+g.bars)%g.bars+phase)/g.bars}
function writeNotes(fn){
 const clip=g.clip
 return update(fn,()=>{sync();composer();if(g.clip!==clip)foot()})
}
function deskApi(){
 return {g,autoRack:mode||focusPad===null?g:focusPad==='sum'?g.kit.bus:g.kit.pads[focusPad].patch,focus:mode?null:focusPad,
   switchRack:k=>{focusPad=k==='main'?null:k==='sum'?'sum':+k;localMix=focusPad!==null&&hasLocalMix(active());draw()},
   icon,format:val,checkpoint,openPad:selectRack,root:main,mode,isPlaying:()=>run,playPosition:clipPos,syncLoop:sync,preview:previewPitch,seek:seekClip,redraw:draw,update,writeNotes,notify:toast,nice,download,
   source:g.clip?'':btn('source','Use piano roll','','active','Switch this legacy patch to piano roll notes'),renderPad}
}
async function renderPad(i,lock={}){
 try{await ensureAudio()}catch(e){return toast(e.message)}
 const data=structuredClone(g)
 while(data.drums.length<=i)data.drums.push({sound:0,division:'1/16',hits:[]})
 const row=data.drums[i]
 if(!row)return
 delete data.drumPatterns;delete data.loop;delete data.swing
 data.drums.forEach((a,j)=>{a.hits=j===i?[0]:[];a.muted=i!==j;a.solo=false;a.steps=j===i?{0:{...lock,chance:100,shift:0}}:{};delete a.span})
 for(const t of [data,...data.layers]){t.clip=true;t.solo=false;t.muted=false;t.notes=[[],[]];t.offset=0}
 data.wires=data.wires.filter(([,dest])=>dest!=='strips.Main')
 const e=new Ensemble(ctx.sampleRate),buf=ctx.createBuffer(2,Math.ceil(ctx.sampleRate*.8),ctx.sampleRate)
 e.set(data);e.running=true
 const block=Math.ceil(ctx.sampleRate/60),positions=[],l=buf.getChannelData(0),r=buf.getChannelData(1)
 for(let j=0;j<l.length;j+=block){
   e.render(l.subarray(j,j+block),r.subarray(j,j+block))
   positions.push(playheads(e.kit[i].part))
 }
 const audition={positions,i,block,start:ctx.currentTime}
 auditions.push(audition)
 const source=ctx.createBufferSource();source.buffer=buf;source.connect(work)
 source.onended=()=>{auditions=auditions.filter(a=>a!==audition);if(tab==='Rack')paint()}
 source.start()
}
import {files} from './file-desk.js'
import {labels,prepare,patchOf,nameOf} from './documents.js'
import {summary,scopePanel} from './scope-ui.js'
import {drawPanel,pitchLabel} from './visual-panels.js'
import {describe,domains} from './bindings.js'
import {polyPort,resolve,owner,signature,isBoundary} from './voices.js'
import {laneCount} from './ensemble.js'
let poly=new Set(),copies=1,scopeId=''
import {Ensemble} from './ensemble.js'
import {settings,trackStrip,mutation,randomize,coord,editor,special} from './studio.js'
import {initial} from './synthesis.js'
let phases={},bank='A',alternate=null,variation=8,detail='',netMode='Disturb',selected=-1,point=1
import {count,beat,ticks,seconds} from './rhythm.js'
import {meterControls} from './sequencer.js'
import {sources,isExpression,phrase} from './expression.js'
import {signalType,expressionColor,expressionBar,portHelp,curveView} from './views.js'
import {routeRange,response} from './bindings.js'
let effective={},scratchSelection
const wireColor=key=>key.startsWith('strips.Main')?'#fc96b6':key.startsWith('strips.Drums')?'#f8bb84':isExpression(key)?(expressionColor(key.split('.')[1])||'#efb684'):types[node(key.split('.')[0]).t].color
import {types,colors,make,factory,actual,norm,clamp,roots,ports,validate} from './modules.js'
import {Engine,laneValue} from './engine.js'
const $=q=>document.querySelector(q),all=q=>[...document.querySelectorAll(q)],main=$('main'),dlg=$('dialog')
const esc=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;').replaceAll('>','&gt;')
const paths={
 slope:'M2 18L7 5L14 18L19 5L22 18',turing:'M2 17h4V7h5v6h5V4h6M2 21h20',
 bernoulli:'M2 12h7m0 0q3 0 5-6h8M9 12q3 0 5 6h8',resonator:'M3 20V4m5 16V8m6 12V10m7 10v-7',
 stereofilter:'M2 6h8q5-6 6 2l5 8M2 13h8q5-5 6 1l5 7',
 power:'M12 3v9 M7.3 5.4a9 9 0 1 0 9.4 0',
 editName:'M4 16 16 4l4 4L8 20l-5 1zM13 7l4 4',
 collapse:'M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3zM8 12h8',
 unfold:'M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3zM8 12h8M12 8v8',
 compress:'M3 5v14M21 5v14M6 9l3 3-3 3M18 9l-3 3 3 3',
 widen:'M3 5v14M21 5v14M10 9l-3 3 3 3M14 9l3 3-3 3',
 duplicate:'M8 8h13v13H8zM16 5V3H3v13h2',
 paste:'M9 5H5v16h14V5h-4M9 3h6v4H9zM9 12h6M9 16h4',
 routing:'M3 4h6v6H3zM15 14h6v6h-6zM6 10v7h9M9 7h9v7',
 expand:'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
 settings:'M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7zM13 14h4v6h-4z',
 pads:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
 layers:'M2 7l10-5 10 5-10 5z M2 12l10 5 10-5 M2 17l10 5 10-5',
 Rack:'M3 4h18v7H3z M3 14h18v6H3z M7 7h1m3 0h1m-5 10h1m3 0h1',
 Modulation:'M2 12Q7 -4 12 12T22 12',Automation:'M3 18L10 7l5 7 6-10 M1 16h4v4H1z M8 5h4v4H8z M13 12h4v4h-4z',
 Composer:'M9 18V5l12-2v13M9 18a3 3 0 1 1-3-3h3M21 16a3 3 0 1 1-3-3h3',Scope:'M2 12h5l3-9 4 18 3-9h5',
 save:'M4 3h13l4 4v14H3V3z M8 3v6h8V3 M8 21v-8h8v8',folder:'M2 6h8l2 2h10v12H2z M2 6V4h7l2 2',
 add:'M12 4v16M4 12h16',close:'M5 5l14 14M19 5L5 19',down:'M6 9l6 6 6-6',up:'M6 15l6-6 6 6',more:'M5 12h.2m6.6 0h.2m6.6 0h.2',
 undo:'M9 5L3 11l6 6M3 11h11q7 0 7 8',redo:'M15 5l6 6-6 6M21 11H10q-7 0-7 8',
 cable:'M4 4v5a5 5 0 0 0 10 0v-2a3 3 0 0 1 6 0v13M2 3h4M18 21h4',
 keys:'M2 5h20v14H2z M7 5v14m5-14v14m5-14v14 M6 6v6h2V6m8 0v6h2V6',
 play:'M6 4l13 8-13 8z',stop:'M5 5h14v14H5z',pause:'M6 4h4v16H6zM14 4h4v16h-4z',volume:'M3 9h4l5-5v16l-5-5H3z M16 8q4 4 0 8m3-11q7 7 0 14',
 cartesian:'M3 3h18v18H3zM9 3v18m6-18v18M3 9h18M3 15h18',stepseq:'M2 19h5v-8h5V5h5v10h5',cvseq:'M4 18V9m5 9V4m5 14v-6m5 6V6',arp:'M2 17h4m1-4h4m1-4h4m1-4h4',
 busclock:'M21 12a9 9 0 1 0-18 0 9 9 0 0 0 18 0M12 6v6l4 2',allocator:'M3 12h6l5-8h7M9 12h12M9 12l5 8h7',seqswitch:'M2 4h5m-5 8h5m-5 8h5M7 4l10 8h5',divider:'M2 10V4h5v6h5V4h5v6h5M2 20v-6h10v6h10',
 eu:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 3v3m0 12v3m-9-9h3m12 0h3',
 chaos:'M12 12C-2 -10 -1 27 12 12S25 34 12 12 0 22 12 12 25 2 12 12',
 hold:'M2 16h5V6h6v7h5V9h4',quant:'M2 19h5v-5h5V9h5V4h5',osc:'M2 17L11 5v14L21 5v13',
 env:'M2 20L7 4l5 9h6l4 7',fold:'M2 16L6 5l4 14 4-14 4 14 4-11',filter:'M2 8h8q4-6 6 2l5 10',
 delay:'M3 5v14m5-12v10m5-8v6m5-4v2',out:'M2 10v4m5-9v14m5-16v18m5-14v10m5-7v4',
 export:'M12 3v12m-5-5 5 5 5-5M3 15v6h18v-6',trash:'M3 6h18M9 3h6M6 6l1 15h10l1-15',help:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9a3 3 0 1 1 4 3l-1 2m0 3h.1'
}
const icon=k=>k?'<svg viewBox="0 0 24 24" fill="'+(['play','pause','stop'].includes(k)?'currentColor':'none')+'" stroke="currentColor" stroke-width="'+(k==='more'?3.5:1.8)+'" stroke-linecap="round" stroke-linejoin="round"><path d="'+(paths[k]||paths.Scope)+'"/></svg>':''
const btn=(id,label='',ic='',cls='ghost',title=label,details)=>'<button data-do="'+id+'" class="'+cls+'" '+(details?help(details):'title="'+esc(title)+'"')+' aria-label="'+esc(title||id)+'">'+icon(ic)+label+'</button>'
const arr=(n,f)=>Array.from({length:n},(_,i)=>f(i)).join(''),pad=n=>String(n).padStart(2,'0')
import {browser} from './sound-browser.js'
import {padPatch,ensureKit} from './kit.js'
import {importSample,pcm,sounds} from './percussion.js'
import {picker} from './catalog.js'
let detailed=false
let focusPad=null,lastPad=0,laneSource='pad1',copiedPad,localMix=false
function active(){
 if((tab==='Composer'&&(!isAutomation()||mode))||focusPad===null)return g
 return focusPad==='sum'?g.kit.bus:g.kit.pads[focusPad]?.patch||g
}
function view(){return active()===g?g:{...g,...active(),clip:true}}
function selectRack(i){
 $('#tracks').classList.remove('revealed')
 focusPad=i
 if(Number.isInteger(i)){lastPad=i;laneSource='pad'+(i+1)}
 tab='Rack';localMix=i!==null&&hasLocalMix(active())
 if(localMix){folded.delete('mix');folded.delete('sends')}
 folded.delete('main');resetView();draw()
}
function targets(){
 const tab=(id,title,ic,selected)=>`<button data-do="${id}" aria-pressed="${selected}">${icon(ic)}${title}</button>`
 return `<div class="rackTabs" role="group" aria-label="Instrument">${tab('mainRack','Main','keys',focusPad===null)}${tab('kitRack','Drums','pads',focusPad!==null)}</div>`
}
function signalRow(){
 const options=g.drums.map((_,i)=>['pad'+(i+1),pad(i+1)+' · '+g.kit.pads[i].patch.name])
 options.push(['mainHeld','Main · newest held'])
 if(!options.some(([k])=>k===laneSource))laneSource='pad1'
 const selector=`<select aria-label="Shared lane source" id="laneSource">${options.map(([id,name])=>'<option value="'+id+'" '+(laneSource===id?'selected':'')+'>'+esc(name)+'</option>').join('')}</select>`
 return expressionBar(view(),detailed,focusPad,laneSource,selector)
}
function nameField(id,label,value){
 return `<label class="inlineName" ${help({title:value,body:'Click to rename the '+label.toLowerCase()+'.'})}><input id="${id}" aria-label="${label} name" autocomplete="off" spellcheck="false" maxlength="96" value="${esc(value)}">${icon('editName')}</label>`
}
function padControls(p){
 const slider=(key,label,min,max,scale,suffix,body)=>{
   const value=Math.round(p[key]*scale),pc=(value-min)*100/(max-min)
   return `<div class="padParam" ${help({title:label,body})}>
     <label>${label}<input type="number" data-pad-setting="${key}" aria-label="${label} value" data-scale="${scale}" min="${min}" max="${max}" step="1" value="${value}"><span>${suffix}</span></label>
     <input type="range" aria-label="Pad ${label.toLowerCase()}" data-pad-range="${key}" data-scale="${scale}" min="${min}" max="${max}" step="1" value="${value}" style="--pos:${pc}%;--base:${min<0?50:0}%">
   </div>`
 }
 return `<div class="padIdentity"><small>${g.drums[focusPad]?'Pad':'Idle'} ${pad(focusPad+1)}</small>${nameField('padTitle','Pad',p.patch.name)}</div>
   <div class="padMix">
   ${slider('level','Level',0,200,100,'%','Sets the pad gain before the kit bus. 100% is unity.')}
   ${slider('pan','Pan',-100,100,100,'%','Negative values pan left. Zero is center.')}
   ${slider('gate','Gate',1,4000,1,'ms','How long each hit holds the gate open.')}
   <label class="chokeGroup" ${help({title:'Choke group',body:'A hit cuts off other pads in the same group. Use this for open and closed hi-hats.'})}>Choke<select aria-label="Choke group" data-pad-setting="choke">${arr(17,i=>'<option value="'+i+'" '+(p.choke===i?'selected':'')+'>'+(i||'Off')+'</option>')}</select></label>
   </div>`
}
function kitRack(cards){
 const bus=focusPad==='sum',p=g.kit.pads[focusPad],n=strips(active())
 const list=g.kit.pads.map(({patch},i)=>{
   const r=g.drums[i],name=patch.name
   return `<div data-lane="${i+1}" class="padLine ${i===focusPad?'current':''}">
     ${btn('listen:'+i,'','play','ghost','Audition '+name)}
     ${btn('pad:'+i,'<small>'+pad(i+1)+'</small><span>'+esc(name)+'</span>','','ghost padSelect','Edit pad '+(i+1)+' '+name)}
     ${btn('loadPad:'+i,'','folder','ghost padLoad','Load patch into pad '+pad(i+1)+' · '+name)}
     ${!r?'<small>Idle</small>':btn('silence:'+i,'M','',r.muted?'active':'ghost','Mute '+name)+btn('isolate:'+i,'S','',r.solo?'active':'ghost','Solo '+name)}
   </div>`
 }).join('')
 const edit=bus?'<strong>Kit bus</strong><small>Stereo sum</small>':padControls(p)
 const actions=(bus?'':btn('copyPad','','duplicate','ghost','Copy pad')+(copiedPad?btn('pastePad','','paste','ghost','Paste pad'):''))+btn('localMix','','routing',localMix?'active':'ghost',localMix?'Hide internal mixer and sends':'Show internal mixer and sends')
 return `<div class="kitGrid"><aside class="padRail"><strong>${esc(g.kit.kitName)}</strong>${list}${btn('kitBus','Σ   Kit bus','',bus?'active':'ghost')}</aside><div class="kitPanel"><div class="padTools">${edit}<div class="padActions">${actions}</div></div><div class="padGraph">${cards}</div></div></div>`
}
import {banks,loadBanks,ready,mapping as sampleMap} from './sample-banks.js'
import {keyboard,mapEditor,makeMap} from './mapping-ui.js'
function sampleLibrary(n){
 const items=[]
 function add(sample,name,group,tags,desc,meta,melodic=false){
   items.push({sample,id:sample.bank??sample,name,group,tags,desc,meta,preview:sample===7?null:()=>{
     const patch=padPatch(),s=patch.nodes.find(x=>x.t==='sampler')
     s.sample=sample;s.p.Mode=melodic?.5:0
     if(melodic)s.p.Release=.16
     return {patch,style:melodic?'Keys':'Hit'}
   }})
 }
 for(const [bank,b] of Object.entries(banks)){
   if(b.group==='Release')continue
   const melodic=b.group==='Keys',tag=melodic?(bank==='grand'?'Acoustic':'Electric'):
     /hat/i.test(b.name)?'Hi-hats':/ride|crash|cymbal/i.test(b.name)?'Cymbals':
     /kick|drum|snare|tom|stick|rim|bongo|conga|timpani/i.test(b.name)?'Drums':
     /wood|claves/i.test(b.name)?'Wood':'Metal & shakers'
   add({bank,version:1,name:b.name},b.name,b.group,[tag],(melodic?'Melodic':'One shot')+' · '+b.zones.length+' samples',b.layers+' velocity layer'+(b.layers===1?'':'s'),melodic)
 }
 sounds.forEach((s,i)=>add(i,'Synth · '+s,'Synthesized',[] ,i===7?'Trigger only':'One shot'))
 modal('Sample library','<div class="sampleLibrary"></div>')
 browser(dlg.querySelector('.sampleLibrary'),{items,title:'samples',scope:'samples',onPick:item=>replaceSample(n,item.sample,item.sample.name??sounds[item.sample])})
}
function sampleTools(n){
 const selected=n.sample??0
 const name=selected.name??sounds[selected]
 return `<div class="sampleTools">${btn('browseSample:'+n.id,'<span>'+esc(name)+'</span>','layers','sampleBrowse soft','Browse samples')}${btn('wavFile:'+n.id,'','folder','soft','Load audio files or drop onto sampler')}${btn('mapSample:'+n.id,'','keys','ghost','Sample map and credits')}</div>${keyboard(n)}<div class="waveTools"><span></span>${btn('zoomOut:'+n.id,'−','','ghost','Zoom out')}<output>1×</output>${btn('zoomIn:'+n.id,'+','','ghost','Zoom in')}${btn('fit:'+n.id,'Fit','','ghost','Show full sample')}</div>`
}
function replaceSample(n,sample,name){
 const target=active(),index=focusPad
 const where=index==='sum'?'Kit bus':Number.isInteger(index)?'Drum pad '+pad(index+1):'Main instrument'
 const current=typeof n.sample==='object'?n.sample.name:sounds[n.sample??0]
 confirmLoad({kind:'sample',name,destination:where+' / '+target.name+' / '+cname(n.id),replaces:current,accent:index===null?'main':'drum',
   description:(Number.isInteger(index)?'Renames this pad after the sample. ':'')+(sample?.bank&&banks[sample.bank].group==='Keys'?'Uses gated playback. Keeps existing cables.':'Keeps the sampler settings and patch connections.'),apply:()=>update(()=>{
     if(dlg.querySelector('.sampleLibrary'))dlg.close()
     n.sample=sample
     if(sample?.zones)n.p.Mode=.5
     if(sample?.bank){
       const melodic=banks[sample.bank].group==='Keys'
       n.p.Mode=melodic?.5:0
       if(melodic)n.p.Release=.16
     }
     if(Number.isInteger(index))target.label=target.name=name.replace(/\.[^.]+$/,'').slice(0,48)
   })})
}
async function loadFiles(n,files,zone){
 const list=[...files]
 if(zone==null&&list.length===1)return loadSample(n,list[0])
 if(!list.length)return
 try{
   await ensureAudio()
   const samples=[]
   for(const file of list)samples.push(await importSample(file,ctx))
   const map=makeMap(samples,zone,n.sample)
   if(node(n.id)!==n)return
   dlg.close();replaceSample(n,map,map.name)
 }catch(e){toast(e.message)}
}
async function loadSample(n,file){
 if(!file)return
 try{
   await ensureAudio()
   const sample=await importSample(file,ctx)
   if(node(n.id)!==n)return
   if(!dlg.open)replaceSample(n,sample,file.name)
 }catch(e){toast('Sample import failed · '+e.message)}
}
import {waveform,pointAt,windowOf,zoom,trim} from './waveform.js'
import {playheads} from './playheads.js'
let liveHeads={},liveFocus=null,auditions=[],display={},requestKey=''
function requestDisplay(){
 if(!work)return
 const desired={ids:tab==='Rack'?Array.from(all('[data-display],[data-seq]'),el=>el.dataset.display||el.dataset.seq).sort():[],probe:null}
 const key=JSON.stringify(desired)
 if(key===requestKey)return
 requestKey=key;work.port.postMessage({display:desired})
}
function activeDisplay(){
 return display.live&&display.mode===mode&&liveFocus===(active()===g?null:focusPad)&&(run||display.preview)
}
function cursors(id){
 const focus=active()===g?null:focusPad
 const heads=liveFocus===focus?[...liveHeads[id]||[]]:[]
 for(const a of auditions)if(a.i===focus){
   const frame=Math.floor((ctx.currentTime-a.start)*ctx.sampleRate/a.block)
   heads.push(...a.positions[frame]?.[id]||[])
 }
 return heads
}
function wavePoint(el,n,e){
 const b=el.getBoundingClientRect()
 return pointAt(n,e.clientX-b.x,e.clientY-b.y,b.width,b.height)
}
function waveMove(d,e){
 const v=windowOf(d.n),b=d.el.getBoundingClientRect()
 const x=(e.clientX-b.left)/b.width
 if(d.action==='pan')v.left=clamp(d.left+(d.x-x)*v.span,0,1-v.span)
 else if(d.action==='overview')v.left=clamp(x-v.span/2,0,1-v.span)
 else{
   const value=trim(d.n,d.action,d.start+(x-d.x)*v.span)
   if(value===d.n.p[d.action])return
   if(!d.changed){checkpoint();d.changed=true}
   setKnob(d.n.id+'.'+d.action,value);return
 }
 paint()
}
document.addEventListener('wheel',e=>{
 const el=e.target.closest('.sampler canvas[data-display]')
 if(!el||drag)return
 e.preventDefault()
 const n=node(el.dataset.display),rect=el.getBoundingClientRect()
 zoom(n,e.deltaY>0?.8:1.25,(e.clientX-rect.left)/rect.width);paint()
},{passive:false})
let g=bloom(),tab='Rack',run=false,mode=0,scratch=false,phase=0,signals={},traces={},ctx,work,undo=[],redo=[],wire=true,chosen='',drag,sel=[],group=false,timer,pattern='Arpeggio',oct=36
function toast(s){$('#toast').textContent=s;clearTimeout(timer);timer=setTimeout(()=>$('#toast').textContent='',2900)}
function modal(title,html){dlg.onclick=dlg.onchange=dlg.oninput=dlg.onclose=null;dlg.classList.remove('routing','studio','networkEditor','instrumentDesk','deleteDesk');dlg.innerHTML='<div class="bar"><h2>'+esc(title)+'</h2>'+btn('close','','close','ghost','Close')+'</div>'+html;if(!dlg.open)dlg.showModal()}
const node=id=>active().nodes.find(n=>n.id===id),param=k=>ports(view(),'params')[k],cname=id=>['sendin','sendout'].includes(node(id).t)?'Send '+node(id).section+(node(id).t==='sendin'?' input':' output'):types[node(id).t].name+(id.includes('_')?' '+(active().nodes.indexOf(node(id))+1):''),nice=k=>k.startsWith('strips.')?k.slice(7).replace(/^Main/,active()===g?'Instrument ':focusPad==='sum'?'Kit output ':'Kit bus ').replace(/^Drums/,active()===g?'Drums ':'Pad sum ').replace('Send','Send ').trim():isExpression(k)?(k.startsWith('note.')?'Note':k.startsWith('mainHeld.')?'Main newest':'Pad '+k.split('.')[0].slice(3))+' · '+k.split('.')[1]:cname(k.split('.')[0])+' · '+(k.split('.')[1]==='Pair'?'Stereo':k.split('.')[1])
function val(d,x){if(d[3]==='sendGain')return !x?'−∞ dB':(60*Math.log10(x)).toFixed(1)+' dB';if(d[3]==='fader')return faderLabel(x);let a=actual(d,x),u=d[3];if(toneLabels[u])return toneLabels[u][a];if(u==='playback')return ['One shot','Gated','Loop'][a];if(u==='switch')return a?'On':'Off';if(u==='division')return delayTimes[a].label;return ({root:roots,scale:['Major','Minor','Pent.','Chrom.'],wave:['Sine','Saw','Square','Tri']})[u]?.[a]??(u==='%'?Math.round(100*a)+'%':u==='pan'?Math.abs(a)<.01?'Center':Math.round(Math.abs(a)*100)+(a<0?' L':' R'):(a>=100||d[4]?Math.round(a):+a.toFixed(1))+u)}
function snapshot(){return JSON.stringify({g,alternate,bank})}
function restore(value){({g,alternate,bank}=JSON.parse(value))}
function checkpoint(){scratchStore.schedule();undo.push(snapshot());if(undo.length>65)undo.shift();redo=[]}
let banksLoading=false,bankSignature=''
function warmBanks(){
 const sig=[g,...(g.kit?.pads||[]).map(p=>p.patch),g.kit?.bus].flatMap(t=>t?.nodes?.map(n=>n.sample?.bank).filter(Boolean)||[]).join(',')
 if(bankSignature===sig)return
 bankSignature=sig
 if(!sig){banksLoading=false;loadBanks(g,work);return}
 banksLoading=true
 loadBanks(g,work).then(()=>{banksLoading=false;paint()}).catch(e=>{bankSignature='';banksLoading=false;toast(e.message)})
}
function sync(){scratchStore.schedule();warmBanks();ensureKit(g);validate(g);if(active()!==g)validate(active());if(work){for(const t of [g,...g.layers])for(const ns of t.notes)identity(ns);publisher.send(work,playbackSequence(g));work.port.postMessage({focusPad:active()===g?null:focusPad})}for(let [k,h] of [['undo',undo],['redo',redo]])if($('[data-do='+k+']'))$('[data-do='+k+']').disabled=!h.length}
function update(fn,refresh=draw){
 const before=snapshot()
 try{fn();ensureKit(g);validate(g);if(active()!==g)validate(active())}catch(e){restore(before);toast(e.message);draw();return false}
 undo.push(before);if(undo.length>65)undo.shift();redo=[]
 refresh();return true
}
let audioReady,previewSerial=0
async function ensureAudio(){
 if(!audioReady)audioReady=(async()=>{
   ctx=new AudioContext()
   await ctx.audioWorklet.addModule('./processor.js')
   work=new AudioWorkletNode(ctx,'voltaflora',{outputChannelCount:[2]})
   work.connect(ctx.destination)
   work.port.onmessage=e=>{[phase,signals,traces,effective,phases={},elapsed=0,peaks=[],perVoice=[],meters={},liveHeads={},liveFocus]=e.data;display=e.data[13]||{};modActivity=e.data[12]||{};if(cableWatch)refreshCable(e.data[11])}
   requestKey='';requestDisplay()
   if(cableWatch)work.port.postMessage({tap:cableWatch.tap})
   sync()
 })().catch(err=>{audioReady=null;ctx=null;work=null;throw err})
 await audioReady
 await ctx.resume()
 await loadBanks(g,work)
}
async function play(reset=false){
 ++previewSerial
 try{
   await ensureAudio()
   work.port.postMessage({mode,run,reset});transport()
 }catch(e){run=false;toast(e.message);transport()}
}
async function previewPitch(pitch,velocity,force){
 if(run&&!force)return
 const serial=++previewSerial
 try{
   await ensureAudio()
   if(serial===previewSerial)work.port.postMessage({preview:{pitch,velocity}})
 }catch(e){toast(e.message)}
}
async function seekClip(pos){
 if(mode)return toast('Turn off the scratchpad to seek the main loop.')
 try{
   await ensureAudio()
   const bars=Math.min(g.bars-1e-8,pos*g.bars)
   if(sequence.isolate&&sequence.bar!==Math.floor(bars)){
     sequence.bar=Math.floor(bars)
     sync();composer()
   }
   elapsed=Math.floor(bars);phase=bars-elapsed
   work.port.postMessage({seek:bars})
 }catch(e){toast(e.message)}
}
const tabs=['Rack','Composer']
function header(){
 $('#top').innerHTML='<div class="brand row"><svg viewBox="0 0 40 42" fill="none" stroke="currentColor" stroke-width="2.2">'+arr(6,i=>'<ellipse transform="rotate('+i*60+' 20 21)" cx="20" cy="12" rx="5.5" ry="9"/>')+'<circle cx="20" cy="21" r="3" fill="currentColor"/></svg>Voltaflora</div><nav class="middle">'+tabs.map(k=>btn(k,k==='Composer'?'Sequence':k,k,k===tab?'here':'')).join('')+'</nav><div class="row">'+btn('variations','A/B','','ghost','Variations')+btn('help','','help','ghost','Quick guide')+btn('files','Files','folder','soft','Files',{title:'Files',body:'Open, save or export a patch, kit, sequence or project.',gestures:[['Ctrl/⌘ + S','Open Save']]})+'</div>'
}
function strip(){$('#tracks').innerHTML=trackStrip(g,btn,bank)}
function clockText(){
 return pad(mode?1:elapsed+1)+'.'+pad(1+Math.floor(phase*g.meter[0]))+'.'+pad(1+Math.floor(phase*count(g))%beat(g))
}
let transportMore=false,rackScroll=false,scratchTool='Draw'
function transport(){
 $('#transport').innerHTML='<div class="row">'+nameField('projectName','Project',nameOf(g,'project'))+'<div class="sep"></div>'+btn('undo','','undo','ghost','Undo')+btn('redo','','redo','ghost','Redo')+'</div><div class="middle row">'+btn('play','',run?'pause':'play','primary',run?'Pause':'Play')+btn('stop','','stop','','Stop and rewind')+'<div class="readout" id="clock">'+clockText()+'</div><input id="bpm" class="tempo" type="number" aria-label="Tempo" min="35" max="250" value="'+g.bpm+'"><small>BPM</small>'+meterControls(g)+swingControl(g)+btn('transportMore','','more','mobileOnly '+(transportMore?'active':'ghost'),transportMore?'Hide transport settings':'Project, meter, swing and volume')+'</div><div class="row hide">'+btn('mute','','volume',g.volume?'ghost':'active','Mute')+'<input type="range" id="volume" aria-label="Master volume" value="'+g.volume*100+'"><small id="vol">'+Math.round(100*g.volume)+'%</small></div>'
 $('#transport').classList.toggle('expanded',transportMore)
 bindSwing(g,$('#transport'),checkpoint,sync)
 sync()
}
const root=(x,r=21)=>[28+Math.sin((x*270-135)*Math.PI/180)*r,28-Math.cos((x*270-135)*Math.PI/180)*r].join(' ')
function arc(x,r=23){return 'M'+root(0,r)+'A'+r+' '+r+' 0 '+(x>2/3?1:0)+' 1 '+root(x,r)}
const unity=faderPosition(1)
const ticksDB=[6,0,-6,-12,-18,-24,-36,-60,-Infinity].map(db=>{
 const label=db===-Infinity?'−∞':db>0?'+'+db:db
 return '<i style="bottom:'+100*faderPosition(10**(db/20))+'%">'+label+'</i>'
}).join('')
function fader(id,x,linked){
 const name=id.split('.')[1].slice(0,-3),label=faderLabel(x)
 const routes=active().mods.filter(m=>m.dest===id).length
 return '<div class="control fader '+(linked?'linked':'')+'" data-knob="'+id+'" tabindex="0" role="slider" aria-label="'+name+' volume" aria-orientation="vertical" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+(100*x).toFixed(3)+'" aria-valuetext="'+label+'" '+controlHelp(name+' volume',true)+'>'+
 '<span data-config="'+id+'">Volume'+(routes?' <em>'+routes+'</em>':'')+'</span>'+
 '<div class="throw"><div class="dbScale">'+ticksDB+'</div><div class="slot"><div class="cap" style="bottom:'+100*x+'%"></div>'+(linked?'<i data-follow="'+id+'"></i>':'')+'</div></div><b>'+label+'</b></div>'
}
function toneChoice(id,d,x){
 const label=nice(id)
 return '<select class="timeChoice toneChoice" aria-label="'+label+' choice" data-time="'+id+'">'+toneLabels[d[3]].map((name,i)=>'<option value="'+i+'" '+(actual(d,x)===i?'selected':'')+'>'+name+'</option>').join('')+'</select>'
}
function timeChoice(id,index){
 const label=nice(id)+' division'
 return '<select class="timeChoice" aria-label="'+label+'" '+help({title:'Delay division',fields:[['1/8','Straight'],['1/8.','Dotted'],['1/8T','Triplet']]})+' data-time="'+id+'">'+delayTimes.map(({label},i)=>
   '<option value="'+i+'" '+(i===index?'selected':'')+'>'+label+(i===index?'':label.endsWith('.')?' dotted':label.endsWith('T')?' triplet':' straight')+'</option>'
 ).join('')+'</select>'
}
function controlHelp(name,fader=false){
 const parts=name.split(' · ')
 return help({title:parts.pop(),tag:parts[0],gestures:[
   [fader?'Click or drag':'Drag vertically',fader?'Set the level':'Change the value'],
   ['Shift + drag','Fine adjustment'],
   ['Double-click',fader?'Return to 0 dB':'Reset to default'],
   ['Click label','Edit modulation']
 ]})
}
let modActivity={}
function refreshDepths(parent=$('#rack')){
 if(!parent)return
 for(const arc of parent.querySelectorAll('.depthArc')){
   const m=active().mods[arc.dataset.depth]
   if(!m)continue
   const [id,k]=m.dest.split('.')
   drawRange(arc,node(id).p[k],m.depth,arc.dataset.type,m.polarity)
 }
}
function editRoute(arc){
 const i=+arc.dataset.depth
 mods(active().mods[i].dest,i)
 const row=dlg.querySelector('[data-mod="'+i+'"]')
 row?.classList.add('currentMap')
 row?.scrollIntoView({block:'nearest'})
 row?.querySelector('[data-field=depth]')?.focus({preventScroll:true})
}
function startDepth(arc,e){
 const m=active().mods[arc.dataset.depth]
 const d=drag={type:'depth',arc,m,y:e.clientY,initial:m.depth,before:snapshot()}
 e.preventDefault()
 arc.setPointerCapture(e.pointerId)
 routeOverlay($('#rack'),active().mods,arc,wireColor)
 const read=document.createElement('output')
 read.className='depthValue'
 read.style.color=wireColor(m.src)
 read.textContent=percent(m.depth)
 arc.closest('.control').append(read)
 d.read=read
}
function changeDepth(d,e){
 const value=clamp(d.m.depth+(d.y-e.clientY)/(e.shiftKey?800:125),-1,1)
 d.y=e.clientY
 d.m.depth=Math.round(value*1000)/1000
 d.read.textContent=percent(d.m.depth)
 refreshDepths(d.arc.closest('.control'))
 sync()
}
function finishDepth(d,cancel){
 d.read.remove()
 if(cancel)d.m.depth=d.initial
 if(d.initial!==d.m.depth){undo.push(d.before);if(undo.length>65)undo.shift();redo=[]}
 sync()
 const el=d.arc.closest('.control')
 const [id,k]=d.m.dest.split('.')
 if(el?.isConnected)el.outerHTML=knob(node(id),k)
 refreshDepths()
 routeOverlay($('#rack'),active().mods,null,wireColor)
}
function knob(n,k){
 let x=n.p[k],id=n.id+'.'+k,d=signature(n,types[n.t]).params[k],m=active().mods.find(m=>m.dest===id),l=active().lanes[mode].find(l=>l.dest===id&&l.on)
 if(d[3]==='fader')return fader(id,x,m||l)
 return '<div tabindex="0" role="slider" aria-label="'+nice(id)+'" aria-valuemin="'+d[0]+'" aria-valuemax="'+d[1]+'" aria-valuenow="'+actual(d,x)+'" class="control '+(m||l?'linked':'')+'" data-knob="'+id+'" '+controlHelp(nice(id))+' ><span data-config="'+id+'">'+(d[3]==='sendGain'?'Send '+k.at(-1):['strips','summer'].includes(n.t)?'Pan':n.t==='macro'?esc(n.names['ABCD'.indexOf(k)].slice(0,7)):k)+(m?' <em>'+active().mods.filter(m=>m.dest===id).length+'</em>':'')+'</span><svg viewBox="0 0 56 54">'+arr(13,i=>'<path d="M'+root(i/12,26)+'L'+root(i/12,27.5)+'" stroke="#a9b1b1"/>')+'<path d="'+arc(1)+'" stroke="#101415" fill="none" stroke-width="3"/><path d="'+arc(x)+'" stroke="var(--c)" fill="none" stroke-linecap="round" stroke-width="2.5"/>'+'<circle cx="28" cy="30" r="19.6" fill="#0b0d0e"/><circle cx="28" cy="28" r="18.6" fill="url(#bevel)" stroke="#0c0f11"/><circle cx="28" cy="28" r="15.7" fill="url(#face)" stroke="#555a5c" stroke-width=".6"/><path d="M'+root(x,8)+'L'+root(x,16)+'" stroke="#f5f5ec" stroke-linecap="round" stroke-width="2.6"/>'+(m?ringMarkup(active().mods,id,ports(view(),'outputs'),wireColor,nice,esc):'')+(l?automationArc(l,root):'')+(m||l?'<circle class="meterDot" cx="28" cy="7" r="1.9" data-meter="'+id+'"/>':'')+'</svg>'+(toneLabels[d[3]]?toneChoice(id,d,x):d[3]==='division'?timeChoice(id,actual(d,x)):'<b>'+val(d,x)+'</b>')+'</div>'
}
function cardinality(key){
 return polyPort(poly,key)?'Voice ×'+copies:'Shared'
}
function jack(n,side,k,v,label=k==='Pair'?'Stereo':k){
 let id=n.id+'.'+k,out=side==='outputs',src=active().wires.find(e=>e[out?0:1]===id)?.[0],c=src?wireColor(src):''
 const scope=out?cardinality(id):src?cardinality(src):isBoundary(n)?'Reducer input':cardinality(id)
 const details=portHelp(nice(id),out,v,scope,!out&&src?nice(src):'',k==='Pitch')
 return '<div data-port="'+id+'" '+(out?'tabindex="0"':'')+' aria-label="'+esc(nice(id)+(out?' output':' input'))+'" '+details+' class="jack '+(polyPort(poly,src||id)?'many ':'')+(out?'out':'')+'">'+label+'<i style="--wire:'+c+'" class="socket '+(c?'plug':'')+'"></i></div>'
}
function panel(n){
 const members=active().nodes.filter(x=>x.bundle===n.bundle)
 if(members[0]!==n)return ''
 let has=k=>members.some(a=>k.startsWith(a.id+'.'))
 let knobs=members.map(a=>{let k=Object.keys(a.p)[0];return k?knob(a,k):''}).join('')
 let io=members.map(a=>{
 let d=signature(a,types[a.t])
 return ['inputs','outputs'].map(side=>Object.entries(d[side]).filter(([k])=>side==='outputs'||!active().wires.some(([s,t])=>t===a.id+'.'+k&&has(s))).map(([k,v])=>jack(a,side,k,v)).join('')).join('')
 }).join('')
 return '<article data-bundle="'+n.bundle+'" class="module bundle"  style="--c:'+colors[0]+'"><div class="title">'+icon('Rack')+esc(n.bundleName)+'<div class="grow"></div>'+btn('expand:'+n.bundle,'Open','down','ghost')+'</div><div class="bundleBody"><small>'+members.length+' MODULES</small><div class="params wrap">'+knobs+'</div><div class="jacks wrap">'+io+'</div></div></article>'
}
import {dressPanel} from './panel-controls.js'
function dress(n){
 dressPanel(dlg,{icon,checkpoint,color:n?types[n.t].color:'#99e5c1',symbol:n?.t||'layers',
  format:(key,x)=>val(types[n.t].params[key],x),description:n?types[n.t].description:''})
}
function openScope(id){
 scopeId=id
 const n=node(id)
 studio(cname(id),scopePanel(n,view(),poly,copies,btn))
 dress(n)
}
function displayHelp(n,d){
 if(n.t==='string')return help({title:'String',body:'Drag the gold pluck point or the blue pickup. Physical tuning follows tension and density.'})
 if(n.t==='membrane'||n.t==='cavity')return help({title:'Resonant modes',body:'Drag to set excitation position. Bars show the energy in each mode.'})
 if(n.t==='additive')return help({title:'Harmonics',body:'Draw the level of each partial. The Partials knob sets how many are heard.'})
 if(n.t==='vector')return help({title:'Vector',body:'Drag to blend the four waveforms.'})
 if(n.t==='sampler')return help({title:'Sample waveform',gestures:[
   ['Drag IN or OUT','Trim the sample'],['Scroll','Zoom around the pointer'],
   ['Drag waveform','Pan the view'],['Double-click','Show the full sample']
 ]})
 const label={envelope:'Stage and level of each active envelope',fold:'Transfer curve',selector:'Selected input',diagram:'Settings preview',filter:'Small-signal response · Out',sweep:'Sweep position',delay:'Repeat timing preview',segments:'Shape and active positions',orbit:'Shape and cycle position',duplex:'Live modulator and carrier · waveform preview when stopped',modes:'Resonant modes and energy',scan:'Surface and scan path',network:'Topology and oscillator phases',percussion:'Peak history'}
 return help({title:d.name,body:d.description,fields:[['Display',label[d.display.kind]||'Live signal']],gestures:special.includes(n.t)?[['Click','Open the editor']]:[]})
}
import {sequencePanel,bindSequences,paintSequences} from './sequencing-ui.js'
function controlShown(n,k){
 const id=n.id+'.'+k
 if(active().mods.some(m=>m.dest===id)||active().lanes.some(l=>l.some(a=>a.dest===id)))return true
 if(n.t==='sampler'){
   if(k==='Root')return !sampleMap(n.sample)
   if(k==='Damper')return n.sample?.bank==='grand'
   if(k==='Blend')return sampleMap(n.sample)?.layers>1
   if(k==='Crossfade')return n.p.Mode>=.75
 }
 if(n.t==='cavity'&&k==='Volume')return n.p.Geometry>=.5
 if(n.t==='membrane'&&k==='Aspect')return n.p.Shape>=.5
 return true
}
function moduleCard(n){
 if(n.bundle&&active().nodes.find(x=>x.bundle===n.bundle).closed)return panel(n)
 const i=active().nodes.indexOf(n)
 let expanded=n.t==='mycelium'&&active().nodes.length>=5,d=signature(n,types[n.t]),j=side=>Object.entries(d[side]).map(([k,v])=>jack(n,side,k,v)).join('')
 const scope=summary(n,view(),poly,copies)
 const badge=types[n.t].global?'Global':isBoundary(n)?scope.split(' · ')[0]:poly.has(n.id)?'×'+copies:'Shared'
 const options=btn('edit:'+n.id,badge+icon('more'),'','scopeTag '+(isBoundary(n)?'reduce':poly.has(n.id)?'poly':'single'),cname(n.id)+' module options',{title:cname(n.id),tag:'Module options',body:'Set voice behavior, duplicate or disconnect this module.',fields:[['Voicing',scope.split(' · ').join(', ')]]})
 const power=canBypass(n.t)?'<button class="bypass ghost" aria-label="'+(n.bypass?'Enable ':'Bypass ')+esc(cname(n.id))+'" aria-pressed="'+!!n.bypass+'" data-do="bypass:'+n.id+'" '+help({title:n.bypass?'Bypassed':'Bypass',body:n.bypass?'Click to hear the processed signal again.':'Listen to the dry input. Modulation and effect tails keep running.'})+'>'+icon('power')+'</button>':''
 const mini=btn('mini:'+n.id,n.mini?'<span class="stripName">'+esc(d.name)+'</span>':'',n.mini?'widen':'compress','ghost shrink',(n.mini?'Restore ':'Minimize ')+cname(n.id))
 if(n.mini)return '<article data-id="'+n.id+'" class="module narrow '+(n.bypass?'bypassed':'')+'" style="--c:'+d.color+'">'+mini+'<div class="jacks">'+j('inputs')+j('outputs')+'</div></article>'
 return '<article data-id="'+n.id+'" class="module '+(n.seq?'sequencer '+n.t+' ':'')+(['string','cavity','membrane','exciter','additive','vector','formant'].includes(n.t)?'bodySource ':'')+(n.t==='sampler'?'sampler ':'')+(stereoFx[n.t]?'stereoFx ':'')+(expanded?'feature ':'')+(sel.includes(n.id)?'selected':'')+'" style="--c:'+d.color+'"><div class="title" data-move-module>'+icon(n.t)+'<span class="modName" data-hint="'+esc(d.name)+'">'+esc(d.name)+'</span>'+power+options+btn('remove:'+n.id,'','trash','ghost removeModule','Delete '+cname(n.id))+mini+'</div>'+(n.t==='sampler'?sampleTools(n):'')+(n.seq?sequencePanel(n,active()):'<div class="display '+(special.includes(n.t)?'click':'')+'"><canvas data-display="'+n.id+'" '+(special.includes(n.t)?'tabindex="0" role="button" aria-label="Edit '+esc(d.name)+'" ':'')+displayHelp(n,d)+'></canvas>'+(expanded?'<div class="networkLabel">32 OSCILLATORS · '+n.edges.length+' LINKS</div>':'')+'</div>')+'<div class="params">'+Object.keys(n.p).filter(k=>controlShown(n,k)).map(k=>knob(n,k)).join('')+'</div><div class="jacks">'+j('inputs')+'<div class="grow"></div>'+j('outputs')+'</div></article>'
}
function fold(id,label,meta,actions,content){
 const open=!folded.has(id)
 return '<div class="zone '+(open?'':'shut')+'" data-zone="'+id+'"><div class="zonebar"><button class="fold" aria-expanded="'+open+'" aria-label="'+(open?'Collapse ':'Expand ')+label+'" data-do="fold:'+id+'">'+icon(open?'collapse':'unfold')+label+'</button>'+(id==='main'?targets()+(focusPad===null?'<span class="rackPatch" data-hint="'+esc(g.name)+'">'+esc(g.name)+'</span>'+btn('loadMain','Load patch','folder','ghost loadMain','Load patch into main instrument'):''):'<small>'+meta+'</small>')+'<div class="grow"></div>'+actions+'</div>'+(open?'<div class="zonebody">'+content()+'</div>':'')+'</div>'
}
const fixed=['summer','strips','kit','sendin','sendout']
const busColor=k=>({A:'#86ccff',B:'#d6a7ff',C:'#ffc487'})[k]||'#93edc1'
function terminal(side,label,meter,ports,connected=true,k=''){
 const id=meter==='inMain'?'strips':meter
 return `<article data-id="${id}" class="terminal ${side} ${connected?'':'unplugged'}" style="--c:${busColor(k)}">
 <div data-move-module tabindex="0" role="button" aria-label="Move ${label} ${side}" ${help({title:label+' · '+side.toUpperCase(),body:'Drag to reorder, or use the left and right arrow keys. Double-click to follow the connected module.'})}><svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor"><path d="M1 1h2v2H1zm5 0h2v2H6zM1 6h2v2H1zm5 0h2v2H6zM1 11h2v2H1zm5 0h2v2H6z"/></svg><strong>${side.toUpperCase()}</strong></div><small>${label}</small>
 <div class="pairMeter" aria-label="Stereo peak">${['L','R'].map(ch=>`<div class="peakBar" data-signal="${meter+ch}"><i></i></div>`).join('')}</div>
 ${connected?'':'<small>Unpatched</small>'}<div class="jacks">${ports}</div></article>`
}
function inlineRack(row,src,input,dst,output,thru=false){
 const nodes=rackOrder(row,active().wires,src,dst)
 const cards=nodes.map(n=>n===src?input:n===dst?output:moduleCard(n))
 if(thru)cards.splice(1,0,'<span class="thruLabel">Stereo passthrough</span>')
 return `<div class="modules signalPath${thru?' passThrough':''}">${cards.join('')}</div>`
}
function mainPanel(row){
 const graph=active(),bus=focusPad==='sum',n=strips(graph)
 const label=focusPad===null?'Instrument':bus?'Drums':'Kit bus'
 const src=graph.wires.find(([,t])=>t==='strips.Main')?.[0]
 const input=bus?terminal('in','Pad sum','kit',jack(node('kit'),'outputs','Pair','stereo','Stereo')):''
 const output=terminal('out',label,'inMain',jack(n,'inputs','Main',types.strips.inputs.Main,'Audio'),!!src)
 const thru=bus&&!row.length&&src==='kit.Pair'&&!hasLocalMix(graph)
 return inlineRack(row,bus?node('kit'):null,input,n,output,thru)
}
function sendPanel(k,row){
 if(normalSend(active(),k)){
   const src=boundary(active(),k,'sendin'),dst=boundary(active(),k,'sendout')
   const input=terminal('in','Send '+k,src.id,jack(src,'outputs','Stereo','stereo')+jack(src,'outputs','Mono','audio'),true,k)
   const output=terminal('out','Return '+k,dst.id,jack(dst,'inputs','In',types.sendout.inputs.In,'Audio'),active().wires.some(([,t])=>t===dst.id+'.In'),k)
   return inlineRack(row,src,input,dst,output)
 }
 const input=boundary(active(),k,'sendin'),output=boundary(active(),k,'sendout')
 const port=(n,side,key,label)=>jack(n,side,key,types[n.t][side][key],label)
 const linked=dest=>active().wires.find(w=>w[1]===dest)?.[0]
 const feed=key=>{const source=linked(input.id+'.'+key);return source?nice(source):'Unpatched'}
 const wet=linked(output.id+'.In')
 const missing=sendLinks(active(),k).some(([,dest])=>!linked(dest))
 return '<div class="modules sendRack"><article class="busEnd" style="--c:#86ccff"><strong>Inputs · '+k+'</strong>'+
   '<div class="busInfo"><small>From mixer</small>'+esc(feed('Main'))+'<br>'+esc(feed('Drums'))+'</div>'+
   (missing?btn('relink:'+k,'Reconnect','','soft','Reconnect missing mixer cables for '+k):'')+
   '<div class="jacks">'+port(input,'inputs','Main','Inst')+port(input,'inputs','Drums')+'<div class="grow"></div>'+port(input,'outputs','Mono')+port(input,'outputs','Stereo')+'</div></article>'+
   row.map(moduleCard).join('')+'<article class="busEnd returnEnd" style="--c:#acb3ff"><strong>Output · '+k+'</strong><div class="busInfo"><small>From effect</small>'+esc(wet?nice(wet):'Patch effect here')+'</div>'+
   '<div class="jacks">'+port(output,'inputs','In','Wet')+'<div class="grow"></div>'+port(output,'outputs','Out','Return')+'</div></article></div>'
}
function sendDials(n,k){
 if(!n.channels.length)return ''
 return '<div class="sendBank"><small>Post-fader sends</small><div>'+n.channels.map(bus=>
   '<div class="sendDial" style="--c:'+({A:'#86ccff',B:'#d6a7ff',C:'#ffc487'})[bus]+'">'+knob(n,k+'Send'+bus)+(normalSend(active(),bus)?'':jack(n,'outputs',k+bus,'stereo',bus))+'</div>'
 ).join('')+'</div></div>'
}
function mixView(){
 const m=mixer(active()),kit=node('kit')
 const local=focusPad!==null
 const channels=m.channels.filter(k=>!local||k!=='Drums'||active().wires.some(([s,t])=>t==='strips.Drums'&&s!=='kit.Pair'))
 const destination=!local?'Speakers':focusPad==='sum'?'Drums':'Kit bus'
 return '<div class="mixDeck">'+channels.map(k=>{
   const dry=k==='Main'||k==='Drums',n=dry?strips(active()):m
   const name=k==='Main'?(focusPad===null?'Instrument':focusPad==='sum'?'Kit bus':'Pad'):k==='Drums'?(focusPad===null?'Drums':'Pad sum'):k.startsWith('In')?'Input '+k.slice(2):'Return '+k
   const src=active().wires.find(e=>e[1]===n.id+'.'+k)?.[0]
   const extra=k.startsWith('In'),drum=k==='Drums'
   const standardKit=src==='kit.Pair'&&active().wires.filter(([a])=>a===src).length===1
   const custom=extra||(drum?focusPad!==null||!standardKit:!dry&&!normalSend(active(),k))
   const source=custom?(src?nice(src):'Unpatched'):drum?'Kit bus':dry?(src?nice(src):'Unpatched'):'Send '+k
   const feed=custom?esc(source):btn('jumpRack:'+k,esc(source),'','ghost feedLink','Show '+(drum?'Kit bus':dry?'instrument output':'Send '+k))
   const pads=drum&&custom&&focusPad!=='sum'?'<div class="kitSource">'+jack(kit,'outputs','Pair','stereo')+'</div>':''
   const socket=custom?jack(n,'inputs',k,signature(n,types[n.t]).inputs[k]):''
   return '<div class="channel '+(dry?'origin':'')+'" data-channel="'+k+'" style="--c:'+(src?wireColor(src):'#97a6ae')+'"><div class="channelHead">'+socket+'<strong>'+name+'</strong>'+pads+(k.startsWith('In')?btn('rmchannel:'+k,'×','','ghost','Remove '+name):'')+'</div>'+
   '<small class="feed">'+feed+'</small><div class="params">'+knob(n,k+'Vol')+'<div class="sideStrip">'+knob(n,k+'Pan')+'<div class="peakBar" title="Post-fader peak" data-signal="'+k+'"><i></i></div></div></div>'+(dry?sendDials(n,k):'')+'</div>'
 }).join('')+'<div class="speaker">'+icon('volume')+'<strong>'+destination+'</strong><small>STEREO OUT</small><meter min="0" max="1" id="speakerPeak"></meter></div></div>'
}
let openRibbon=null
function rack(){
 openRibbon=null
 poly=resolve(view());copies=laneCount(view(),mode)
 const keys=sends(active())
 const row=key=>{
   const cards=active().nodes.filter(n=>!fixed.includes(n.t)&&(n.section||'main')===key)
   return key==='main'?mainPanel(cards):sendPanel(key,cards)
 }
 const add=key=>btn('add:'+key,'Module','add','soft','Add module to '+(key==='main'?'instrument':'send '+key))
 const cfg=active().settings
 const armedCount=active().lanes[mode].filter(writing).length
 const tools=group?btn('group','Save group ('+sel.length+')','','soft')+btn('cancel','Cancel'):
   '<div class="rackActions">'+(armedCount?btn('disarm','REC '+armedCount,'','auRec','Disarm automation recording'):'')+btn('voice',String(cfg.voices)+(cfg.unison>1?' × '+cfg.unison:''),'layers','ghost','Voice settings',{title:'Voice settings',fields:[['Voices',cfg.voices],['Unison',cfg.unison]]})+
   btn('routes','<b>'+active().mods.length+'</b>','Modulation','ghost','Modulation routes',{title:'Modulation routes',tag:String(active().mods.length),body:'Edit the sources, depth and response curves for this rack.'})+
   btn('cables','','cable',wire?'lit':'ghost',wire?'Hide cables':'Show cables')+
   btn('rackMore','','more','ghost','Rack options')+'</div>'+add('main')
 const noteActions=focusPad==='sum'?'':btn('detailNotes',detailed?'Basic':'Details',detailed?'collapse':'unfold',detailed?'active':'ghost',detailed?'Show core and connected sockets':'Show shared lanes, articulation and expression')
 const sendsBtn=keys.length<3?btn('send','Send','add','soft','Add effect send'):''
 main.innerHTML='<div id="board"><div id="rack">'+bevel+
 fold('notes','Note input',focusPad===null?(mode?'Scratchpad':g.clip?'Loop':'Generator'):focusPad==='sum'?'Shared':'Pad '+pad(focusPad+1),noteActions,signalRow)+
 fold('main','Instrument','',tools,()=>focusPad===null?row('main'):kitRack(row('main')))+
 (focusPad!==null&&!localMix?'':
 fold('sends','Effect sends',keys.length+' / 3',sendsBtn,()=>keys.map(k=>fold(k,'Send '+k,'Parallel',btn('rmsend:'+k,'','trash','ghost','Remove send '+k)+add(k),()=>row(k))).join('')||'<div class="empty">Add a send to process a parallel copy of your sound.</div>')+
 fold('mix',focusPad===null?'Mixer':'Internal mixer',focusPad===null?mixer(active()).channels.length+' inputs · shared':'Shared',btn('channel','Input','add','soft','Add mixer input'),mixView))+
 '<svg id="wires"></svg></div></div>'
 const jump=document.createElement('select')
 jump.id='jumpTo';jump.className='mobileOnly';jump.setAttribute('aria-label','Jump to rack section or module')
 jump.innerHTML='<option value="">Jump to…</option>'
 const targets=Array.from(main.querySelectorAll('.zone,article[data-id]'))
 for(const [i,el] of targets.entries()){
   const name=el.querySelector('.fold,.modName')?.textContent||el.querySelector('[data-move-module]')?.getAttribute('aria-label')||el.dataset.id
   jump.add(new Option((el.matches('article')?'　':'')+name,i))
 }
 jump.onchange=e=>{
   e.stopPropagation()
   if(jump.value==='')return
   const el=targets[+jump.value]
   jump.value=''
   el.scrollIntoView({block:'start',inline:'nearest'})
 }
 const nav=document.createElement('div')
 nav.className='rackNav'
 nav.innerHTML='<button data-do="rackScroll" aria-pressed="'+rackScroll+'">Scroll</button><button data-do="cancelWire">Cancel cable</button>'
 nav.prepend(jump)
 $('#board').prepend(nav)
 $('#rack').classList.toggle('scrollOnly',rackScroll)
 bindSequences(main,node,update,checkpoint,sync)
 for(const el of main.querySelectorAll('.bodySource canvas[data-display]')){
   const n=node(el.dataset.display)
   if(!['additive','vector','string','membrane','cavity'].includes(n.t))continue
   el.onpointerdown=e=>{
     if(e.button!==0)return
     e.preventDefault();e.stopPropagation();el.setPointerCapture(e.pointerId)
     const start=xy(e,el)[0],k=Math.abs(start-n.p.Pluck)<Math.abs(start-n.p.Pickup)?'Pluck':'Pickup'
     checkpoint()
     let previous=-1
     const move=ev=>{
       const [x,y]=xy(ev,el)
       if(n.t==='additive'){
         const i=Math.min(63,Math.floor(x*64))
         if(previous>=0&&previous!==i)for(let j=previous+Math.sign(i-previous);j!==i;j+=Math.sign(i-previous))n.spectrum[j]=n.spectrum[previous]+(1-y-n.spectrum[previous])*(j-previous)/(i-previous)
         n.spectrum[i]=1-y;previous=i
       }else if(n.t==='vector'){n.p.X=x;n.p.Y=1-y}
       else n.p[n.t==='string'?k:'Position']=x
       paint()
       if(n.t!=='additive')sync()
     }
     el.onpointermove=move;move(e)
     el.onlostpointercapture=()=>{el.onpointermove=el.onlostpointercapture=null;draw()}
   }
 }
 cables()
 refreshDepths();requestDisplay()
}
let cableWatch,watchId=0,cableMenu
function watchCable(container,index){
 const [key]=active().wires[index]
 const tap={key,id:++watchId,focus:active()===g?null:focusPad}
 const display=displayMeter(container,wireColor(key))
 cableWatch={tap,display}
 work?.port.postMessage({tap})
 refreshCable(null)
 return ()=>{
   if(cableWatch?.tap!==tap)return
   cableWatch=null
   work?.port.postMessage({tap:null})
 }
}
function refreshCable(data){
 if(!cableWatch)return
 const {tap,display}=cableWatch
 if(data&&data.id!==tap.id)return
 if(mode&&tap.focus!==null)return display(null,'Drums bypassed in scratchpad')
 if(!run)return display(null,'Playback paused')
 display(data,'Listening…')
}
function cableInfo(s,t,type){
 const fields=[['From',nice(s)],['To',nice(t)]]
 if(active()!==g)fields.unshift(['Rack',focusPad==='sum'?'Kit bus':'Pad '+pad(focusPad+1)+' · '+active().name])
 return {title:signalType[type],tag:cardinality(s),fields}
}
function cables(point){
 const svg=$('#wires'),rack=$('#rack')
 if(!svg)return
 cableMenu?.hidePopover()
 const box=rack.getBoundingClientRect(),outs=ports(view(),'outputs')
 svg.setAttribute('width',box.width);svg.setAttribute('height',box.height)
 const sockets=new Map([...rack.querySelectorAll('[data-port]')].map(el=>[el.dataset.port,el]))
 const snap=point?nearestJack(rack,point)?.closest('.jack.compatible'):null
 rack.querySelector('.snapped')?.classList.remove('snapped')
 snap?.classList.add('snapped')
 rack.classList.toggle('patching',!!chosen)
 const paths=[],hits=[],fan=fanOut(active().wires,sockets)
 const bundles=ribbons(active().wires)
 for(const [i,[s,t]] of (wire?active().wires:[]).entries()){
   const start=sockets.get(s),end=sockets.get(t)
   if(!start||!end)continue
   if(s==='kit.Pair'&&t==='strips.Main'&&end.closest('.passThrough'))continue
   const bundle=bundles.get(i)
   const grouped=bundle&&bundle.key!==openRibbon&&bundle.indices.every(j=>active().wires[j].every(k=>sockets.has(k)))
   const order=fan.get(end)
   const d=cablePath(start,end,box,i,null,grouped?{stripe:order?.i??0}:order)
   const ribbon=grouped?`data-ribbon="${bundle.indices.join(',')}"`:''
   const info=grouped?help({title:'Note ribbon',tag:bundle.indices.length+' signals',body:nice(s).split(' · ')[0]+' → '+nice(t).split(' · ')[0],fields:bundle.indices.map(j=>[active().wires[j][0].split('.')[1],'–']),gestures:[['Click','Separate cables until Esc or the next edit'],['Right-click','Choose a signal to edit']]}):help({...cableInfo(s,t,outs[s]),gestures:[['Drag','Move the nearer end'],['Right-click','Insert or map a module']]})
   const label=esc('Cable from '+nice(s)+' to '+nice(t))
   // Wide targets sit below all visible strokes so a parallel cord cannot
   // steal the pointer from the actual line under it.
   hits.push(`<path class="cableHit" ${ribbon} data-edge="${i}" d="${d}"/>`)
   paths.push(`<g ${ribbon} class="wire ${grouped?'ribbon':''} ${polyPort(poly,s)?'multi':'single'}" data-edge="${i}" tabindex="0" role="button" aria-label="${label}" aria-haspopup="dialog" style="--c:${wireColor(s)}" ${info}>
    <path class="jacket" d="${d}"/><path class="cord" d="${d}"/><path class="flow" d="${d}"/>
   </g>`)
 }
 if(point&&sockets.has(chosen)){
   rack.style.setProperty('--trace',wireColor(chosen))
   const d=cablePath(sockets.get(chosen),snap,box,active().wires.length,point)
   paths.push(`<path class="loose" stroke="${wireColor(chosen)}" d="${d}"/>`)
 }
 svg.innerHTML=hits.join('')+paths.join('')
}
function highlightCable(index){
 traceSource(null)
 for(const el of all('.wire.related'))el.classList.remove('related')
 if(index==null)return
 const [s,t]=active().wires[index],rack=$('#rack')
 rack.classList.add('tracing')
 rack.style.setProperty('--trace',wireColor(s))
 for(const key of [s,t])rack.querySelector('[data-port="'+key+'"]')?.classList.add('traced')
 const selected=rack.querySelector('.wire[data-edge="'+index+'"]')
 selected?.classList.add('traced')
 if(selected?.dataset.ribbon){
   for(const i of selected.dataset.ribbon.split(',')){
     rack.querySelector('.wire[data-edge="'+i+'"]')?.classList.add('related')
     for(const key of active().wires[i])rack.querySelector('[data-port="'+key+'"]')?.classList.add('traced')
   }
 }
}
function inspectCable(index,e){
 const graph=active(),edge=graph.wires[index]
 if(!edge||drag)return
 const [s,t]=edge,type=ports(view(),'outputs')[s]
 cableMenu?.hidePopover()
 if(chosen)choose('')
 const anchor=$('.wire[data-edge="'+index+'"]')||e.target.closest('.jack')||$('[data-port="'+t+'"]')
 const menu=document.createElement('div')
 menu.id='cableMenu'
 menu.popover='auto'
 menu.setAttribute('role','dialog')
 menu.setAttribute('aria-label','Cable modulation and routing')
 menu.style.setProperty('--tint',wireColor(s))
 drawHint(menu,cableInfo(s,t,type))
 const release=watchCable(menu,index)
 const mapping=document.createElement('div')
 mapping.className='cableMap'
 const options=branches(view(),s,t,uid)
 menu.append(mapping)
 const close=()=>menu.hidePopover()
 const button=(parent,label,fn,cls='')=>{
   const b=document.createElement('button')
   b.textContent=label;b.className=cls
   b.onclick=()=>{close();if(active()===graph&&graph.wires.includes(edge))fn()}
   parent.append(b)
   return b
 }
 if(anchor?.dataset.ribbon){
   const picker=document.createElement('div')
   picker.className='strandPick';menu.insertBefore(picker,menu.firstChild)
   for(const j of anchor.dataset.ribbon.split(',').map(Number)){
     const key=graph.wires[j][0]
     const option=button(picker,key.split('.')[1],()=>inspectCable(j,e),index===j?'active':'ghost')
     option.style.color=wireColor(key)
   }
 }
 function controls(which=0){
   mapping.replaceChildren()
   const branch=options[which]
   const title=document.createElement('strong')
   title.textContent='Modulation'
   mapping.append(title)
   if(!branch){
     const p=document.createElement('p')
     p.textContent=type==='buffer'?'Patch Frame into Spectrum, then extract a bin to modulate a control.':'Excitation carries a voice array. Map a scalar signal from the source rack.'
     mapping.append(p)
     return
   }
   if(branch.upstream){
     const label=document.createElement('span')
     label.textContent='Before Voice Exciter · '+nice(branch.source)
     mapping.append(label)
   }
   if(branch.label){
     const decoder=document.createElement('select')
     decoder.ariaLabel='Modulation signal'
     options.forEach((o,i)=>decoder.add(new Option((o.node?'Add ':'Use ')+o.label,i)))
     decoder.value=which
     decoder.onchange=()=>{
       controls(+decoder.value)
       mapping.querySelector('select').focus({preventScroll:true})
       position()
     }
     mapping.append(decoder)
   }
   const source=branch.source
   const routes=graph.mods.filter(m=>m.src===source||m.via===source)
   const existing=new Set(routes.filter(m=>m.src===source).map(m=>m.dest))
   if(routes.length){
     const list=document.createElement('div')
     list.className='cableRoutes'
     for(const m of routes)button(list,nice(m.dest)+'  ·  '+(m.src===source?Math.round(100*m.depth)+'%':'via depth'),()=>mods(m.dest),'ghost')
     mapping.append(list)
   }
   const dest=document.createElement('select')
   dest.ariaLabel='Modulation destination'
   for(const group of modulationTargets(withBranch(view(),s,branch),source,t)){
     if(group.id===branch.node?.id)continue
     const el=document.createElement('optgroup')
     el.label=cname(group.id)
     for(const key of group.keys)if(!existing.has(key))el.append(new Option(nice(key),key))
     if(el.children.length)dest.append(el)
   }
   if(!dest.options.length){
     const message=document.createElement('p')
     message.textContent='No additional compatible parameters in this rack.'
     mapping.append(message);return
   }
   mapping.append(dest)
   const amount=document.createElement('label')
   amount.innerHTML='Depth <input type="range" aria-label="Modulation depth" min="-100" max="100" value="20"><output>+20%</output>'
   const slider=amount.querySelector('input')
   slider.oninput=()=>amount.lastChild.value=(slider.value>0?'+':'')+slider.value+'%'
   mapping.append(amount)
   button(mapping,'Map & edit curve',()=>{
     const key=dest.value
     if(update(()=>{
       if(branch.node){
         graph.nodes.push(branch.node);lockDefaults(graph,branch.node)
         graph.wires.push([branch.feed??s,branch.input])
       }
       graph.mods.push({src:source,dest:key,depth:+slider.value/100,curve:1})
     }))mods(key)
   },'primary')
 }
 controls()
 const available=insertMenu(view(),index,uid)
 const insertButton=button(menu,'Insert module…',()=>insertOnCable(index,available),'insertCable')
 if(!Object.keys(available).length){insertButton.disabled=true;insertButton.textContent='No compatible modules'}
 const actions=document.createElement('div')
 actions.className='cableActions'
 menu.append(actions)
 button(actions,'Branch',()=>{choose(s);toast('Select another input or knob. Esc cancels.')})
 button(actions,'Disconnect',()=>update(()=>graph.wires.splice(graph.wires.indexOf(edge),1)),'cut')
 menu.onbeforetoggle=event=>{
   if(event.newState!=='closed')return
   release();cableMenu=null;highlightCable(null)
   queueMicrotask(()=>menu.remove())
 }
 menu.addEventListener('keydown',event=>{
   if(event.key==='Escape'){event.preventDefault();close();anchor?.focus({preventScroll:true})}
   if(event.code!=='Space'||event.target.matches('button'))event.stopPropagation()
 })
 menu.onpointerdown=menu.onclick=menu.oninput=menu.onchange=event=>event.stopPropagation()
 document.body.append(menu)
 cableMenu=menu
 highlightCable(index)
 menu.showPopover()
 const r=anchor.getBoundingClientRect()
 const x=e.clientX||r.left+r.width/2,y=e.clientY||r.top+r.height/2
 function position(){
   menu.style.left=clamp(x+10,8,Math.max(8,innerWidth-menu.offsetWidth-8))+'px'
   menu.style.top=clamp(y-22,8,Math.max(8,innerHeight-menu.offsetHeight-8))+'px'
 }
 position()
 menu.querySelector('select,button')?.focus({preventScroll:true})
}
function traceSource(port){
 const rack=$('#rack')
 if(!rack)return
 for(const el of rack.querySelectorAll('.traced,.downstream'))el.classList.remove('traced','downstream')
 rack.classList.toggle('tracing',!!port)
 if(!port)return
 const key=port.dataset.port
 rack.style.setProperty('--trace',wireColor(key))
 const labels=[],queue=[key],seen=new Set()
 port.classList.add('traced')
 function mark(dest,depth,via=false){
   if(!depth)labels.push(nice(dest)+(via?' (depth)':''))
   const el=rack.querySelector('[data-port="'+dest+'"],[data-knob="'+dest+'"]')
   const id=dest.split('.')[0],n=node(id)
   const parent=el?.closest('article')||rack.querySelector('[data-id="'+id+'"]')||rack.querySelector('[data-bundle="'+n.bundle+'"]')
   parent?.classList.add('downstream')
   el?.classList.add(depth?'downstream':'traced')
   for(const out of Object.keys(signature(n,types[n.t]).outputs)){
     if(n.t==='strips'&&!out.startsWith(dest.split('.')[1].replace(/(Vol|Pan|Send[A-C])$/,'')))continue
     queue.push(id+'.'+out)
   }
 }
 while(queue.length){
   const src=queue.shift()
   if(seen.has(src))continue
   seen.add(src)
   const depth=src!==key
   active().wires.forEach(([s,t],i)=>{
     if(s!==src)return
     rack.querySelector('.wire[data-edge="'+i+'"]')?.classList.add(depth?'downstream':'traced')
     mark(t,depth)
   })
   for(const m of active().mods)if(m.src===src||m.via===src)mark(m.dest,depth,m.via===src)
 }
 port.dataset.targets=labels.length>4?[...labels.slice(0,3),'+'+(labels.length-3)+' more'].join('\n'):labels.join('\n')
}
for(const event of ['pointerover','pointerout','focusin','focusout'])main.addEventListener(event,e=>{
 if(cableMenu||drag)return
 const current=e.target.closest('.depthArc,[data-knob],.jack.out')
 const next=e.relatedTarget?.closest?.('.depthArc,[data-knob],.jack.out')
 if(current&&current!==next)routeOverlay($('#rack'),active().mods,event==='pointerover'||event==='focusin'?current:null,wireColor)
 const cord=e.target.closest('[data-edge]')
 if(cord){
   if(cord.dataset.edge!==e.relatedTarget?.closest?.('[data-edge]')?.dataset.edge)highlightCable(event==='pointerover'||event==='focusin'?+cord.dataset.edge:null)
   return
 }
 const port=e.target.closest('#rack .jack.out')
 if(!port||port.contains(e.relatedTarget))return
 traceSource(event==='pointerover'||event==='focusin'?port:null)
})
function draw(){cableMenu?.hidePopover();ensureKit(g);if(focusPad>=g.kit.pads.length)focusPad=0;leaveDesk();if(tab!=='Rack'){poly=resolve(view());copies=laneCount(view(),mode)}strip();let old=$('#board'),scroll=old?.scrollLeft||0;header();transport();if(tab==='Rack')rack();if(tab==='Composer')composer();foot();if($('#board'))$('#board').scrollLeft=scroll;requestDisplay();paint()}
function plot(el){
 let w=el.clientWidth,h=el.clientHeight;if(el.width!==w*2||el.height!==h*2){el.width=w*2;el.height=h*2}
 let c=el.getContext('2d');c.setTransform(2,0,0,2,0,0);c.clearRect(0,0,w,h)
 function line(f,col,width=1.5,fill=false){c.beginPath();for(let i=0;i<=w;i++)c.lineTo(i,h*f(i/w));c.strokeStyle=col;c.lineWidth=width;c.stroke();if(fill){c.lineTo(w,h);c.lineTo(0,h);let a=c.createLinearGradient(0,0,0,h);a.addColorStop(0,col+'50');a.addColorStop(1,col+'02');c.fillStyle=a;c.fill()}}
 function grid(dx=w/12,dy=h/4){c.fillStyle='#ffffff0d';for(let x=0;x<w;x+=dx)c.fillRect(x,0,1,h);for(let y=0;y<h;y+=dy)c.fillRect(0,y,w,1)}
 function dot(x,y,r,col){c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fillStyle=col;c.fill()}
 return {c,w,h,line,grid,dot}
}
function panelDisplay(el,n,large=false){
 const d=types[n.t],col=d.color,live=activeDisplay()?display.panels?.[n.id]:null
 const ctl=live?.controls,p={}
 for(const [k,base] of Object.entries(n.p)){
   const v=live&&n.t!=='sampler'?ctl?.[k]??effective[n.id+'.'+k]??base:base
   p[k]=actual(d.params[k],v)
 }
 const chart=plot(el),{w,h,c,grid}=chart
 if(!w||!h)return
 c.save()
 if(large)grid(32,32);else grid()
 c.fillStyle=col;c.strokeStyle=col;c.lineWidth=1.5
 const lead=live?.voices?.[0]
 const status=lead?.stage||(live?'Live':run?'Inactive':'Stopped')
 const voice=live?.lane==null?'':' · V'+(live.lane+1)
 const info=status+voice+(lead?' · '+Math.round(lead.level*100)+'%':'')
 if(el.dataset.monitor!==info)el.dataset.monitor=info
 if(n.t==='sampler'){
   const keys=live?.keys||[],v=windowOf(n)
   const zone=keys.find(([,i])=>i>=0)?.[1]
   if(zone!=null&&v.span===1)v.index=zone
   if(n.sample?.bank&&!ready(n.sample.bank))c.fillText(banksLoading?'Loading recordings…':'Bank unavailable',12,h/2)
   else waveform(n,w,h,c,p,cursors(n.id),live?.bounds)
   const kb=el.closest('article')?.querySelector('.sampleKeys')
   if(kb)for(const key of kb.children)key.classList.toggle('held',keys.some(([x])=>x===+key.dataset.key))
 }
 else{
   const context={...chart,n,d,p,col,live,bpm:g.bpm,clip:!!(mode||active()!==g||g.clip),phase,signals:live?signals:{},trace:live?traces[n.id]:null,phases:live?phases[n.id]:null}
   if(n.bypass)c.globalAlpha=.4
   drawPanel(context,large?(n.t==='mseg'?point:selected):-1,large||n.t==='mycelium'&&h>150)
   if(n.bypass){
     c.globalAlpha=1;c.fillStyle='#19201f';c.fillRect(w-62,3,59,16)
     c.font='10px monospace';c.textAlign='left';c.fillStyle='#ffbd90';c.fillText('BYPASS',w-53,15)
   }
 }
 c.restore()
}
function paint(){
 for(const el of all('[data-display]')){
   const n=node(el.dataset.display)
   if(n)panelDisplay(el,n)
 }
}
let last=0,hadHeads=false,hadDisplay=false,restoreArcs=false
function animate(now){requestAnimationFrame(animate);if(now-last<22)return;last=now
 const running=activeDisplay()
 if(tab==='Rack')paintSequences(main,running?signals:null,running?display.panels:null)
 if($('#clock'))$('#clock').textContent=clockText()
 if(tab==='Rack'&&(running||hadDisplay||auditions.length||Object.keys(liveHeads).length||hadHeads))paint()
 hadDisplay=running;hadHeads=Object.keys(liveHeads).length>0
 const pads=mode||!run?[]:display.pads||[]
 for(const el of all('.signalGroup .jack:not([data-port^="note."])')){
   const [src,k]=el.dataset.port.split('.')
   const pad=src.startsWith('pad')?pads[+src.slice(3)-1]:null
   const on=k==='Trigger'?(pad?pad.flash:display.leadTrigger):signals[src+'.Gate']&&signals[el.dataset.port]
   el.classList.toggle('firing',!!(running&&on))
 }
 for(const el of all('.padLine'))el.classList.toggle('playing',!!pads[+el.dataset.lane-1]?.flash)
 if(dlg.open&&$('#detail'))paintDetail()
 for(const el of all('[data-value]')){
   const k=el.dataset.value,v=signals['note.'+k]??0
   const value=k==='Pitch'?pitchLabel(v):k==='Velocity'?Math.round(v*127):k==='Trigger'?+!!display.trigger:
     ['Pressure','Timbre','Bend','Accent'].includes(k)?+v.toFixed(2):+!!v
   el.textContent=running?value:'–'
   el.parentNode.classList.toggle('firing',!!(running&&value&&k!=='Pitch'&&k!=='Velocity'))
   if(k==='Trigger'&&running)el.parentNode.dataset.monitor=display.triggers+' note starts'
   else if(running)el.parentNode.dataset.monitor='V'+(display.voice+1)
   else delete el.parentNode.dataset.monitor
 }
 if(dlg.open&&dlg.classList.contains('routing')){
   const os=ports(view(),'outputs')
   all('[data-polyread]').forEach(el=>{const k=el.dataset.polyread;el.textContent=!running?'Paused':(polyPort(poly,k)?perVoice:[effective]).map(x=>val(param(k),x[k]??effective[k]??0)).join(' · ')})
   all('[data-response]').forEach(el=>{let m=active().mods[+el.dataset.response];curveView(el,m,os[m.src],running?signals[m.src]??0:null)})
 }
 for(let el of all('[data-meter]')){
   let k=el.dataset.meter
   el.style.display=running?'block':'none'
   el.setAttribute('transform','rotate('+((effective[k]??0)*270-135)+' 28 28)')
 }
 for(const arc of all('.depthArc')){
   const i=+arc.dataset.depth,m=active().mods[i]
   const live=running&&!!m
   arc.classList.toggle('live',live)
   if(!live)continue
   const [id,key]=m.dest.split('.')
   restoreArcs=true
   const origin=display.baselines?.[m.dest]??node(id).p[key]
   drawRange(arc,origin,m.depth,arc.dataset.type,m.polarity)
   motion(arc,origin,modActivity[i]??0)
 }
 if(!running&&restoreArcs){refreshDepths();restoreArcs=false}
 for(const el of all('.cursor')){
   el.hidden=!mode||!run
   el.style.left='calc(46px + (100% - 46px) * '+phase+')'
 }
 for(const el of all('[data-signal]')){
   const peak=running?meters[el.dataset.signal]||0:0
   el.firstElementChild.style.height=100*(1-faderPosition(peak))+'%'
   el.classList.toggle('hot',peak>=1)
 }
 for(const el of all('[data-follow]')){
   el.hidden=!running;el.style.bottom=100*(effective[el.dataset.follow]??0)+'%'
 }
 if($('#speakerPeak'))$('#speakerPeak').value=focusPad===null?display.peak||0:running?display.rackPeak||0:0
 if(tab==='Composer')deskFrame(mode?0:clipPos(),run&&!mode,elapsed+phase,pads,display.voices)
 for(const el of all('[data-peak]'))el.value=peaks[+el.dataset.peak]||0
}
function options(which,current){
 const table=ports(view(),which)
 return Object.keys(table).filter(k=>which!=='outputs'||!domains[table[k]].structured).map(k=>'<option value="'+k+'" '+(k===current?'selected':'')+'>'+nice(k)+macroAlias(k)+' · '+cardinality(k)+'</option>').join('')
}
let target=''
let chosenRoute=-1
function mods(key=target,requested=dlg.open&&dlg.classList.contains('routing')&&target===key?chosenRoute:-1){
 target=key
 const out=ports(view(),'outputs'),routes=active().mods
 const indices=routes.map((m,i)=>i).filter(i=>!key||routes[i].dest===key)
 const i=chosenRoute=indices.includes(requested)?requested:indices[0]??-1
 const m=routes[i]
 const title=key?nice(key):'Modulation routes'
 const value=key?node(key.split('.')[0]).p[key.split('.')[1]]:0
 const base=key?`<div class="modBase"><small>${cardinality(key)}</small><label>Base <input id="baseline" type="range" value="${value}" min="0" step="0.001" max="1"></label><b id="val">${val(param(key),value)}</b><div class="grow"></div>${btn('automate','Automate','Automation')}${btn('routes','All routes','Modulation')}</div>`:''
 const list=indices.map(j=>{
   const r=routes[j]
   return `<button data-do="pickRoute:${j}" aria-pressed="${j===i}" style="--src:${wireColor(r.src)}"><i></i><span>${nice(r.src)}<small>${key?cardinality(r.src):nice(r.dest)}</small></span><b ${j===i?'id="routeDepth"':''}>${Math.round(100*r.depth)}%</b></button>`
 }).join('')
 let editor='<div class="modEmpty">Choose Add route to connect a modulation source.</div>'
 if(m){
   const type=out[m.src],[a,b]=routeRange(m,type)
   const number=(field,title,v,min,max)=>`<label>${title}<input type="number" data-field="${field}" min="${min}" max="${max}" value="${v}"></label>`
   const menu=(field,title,items,current)=>`<label>${title}<select data-field="${field}">${Object.entries(items).map(([k,name])=>`<option value="${k}" ${k===String(current)?'selected':''}>${name}</option>`).join('')}</select></label>`
   const range=type==='pitch'?number('center','Center · MIDI',a,0,127)+number('span','Span · ± st',b,1,127):type==='velocity'?number('low','Min velocity',Math.round(127*a),0,126)+number('high','Max velocity',Math.round(127*b),1,127):''
   const depth=Math.round(m.depth*100)
   editor=`<div class="lane modEdit" data-mod="${i}" style="--src:${wireColor(m.src)}">
    <div class="modPath"><label>Source<select data-field="src">${options('outputs',m.src)}</select></label>
    ${key?'':`<label>Destination<select data-field="dest">${options('params',m.dest)}</select></label>`}
    ${btn('rmMod:'+i,'','trash','ghost','Delete route')}</div>
    <label class="modDepth">Depth<input type="range" min="-100" max="100" value="${depth}" data-field="depth"><b>${depth}%</b></label>
    <div class="modShape"><div><div class="row"><strong>Response</strong><div class="grow"></div>${btn('linear:'+i,'','undo','ghost','Reset to linear')}</div>
    <canvas aria-label="Draw modulation response" data-response="${i}" width="528" height="272" ${help({title:'Response',body:'Drag to draw. The dot follows the input before depth is applied. Choose a curve to replace a drawing.'})}></canvas>
    <div class="modAxis"><span>${domains[type].range[0]}</span>${signalType[type]}<span>${domains[type].range[1]}</span></div></div>
    <div class="modFields">${menu('curve','Curve',{1:'Linear',2:'Quadratic',3:'Cubic',0.5:'Square root',...(m.transfer?{drawn:'Drawn'}:{})},m.transfer?'drawn':m.curve)}
    ${menu('polarity','Polarity',{native:'Native',positive:'Unipolar',bipolar:'Bipolar'},m.polarity??'native')}
    <label ${help({title:'Depth multiplier',body:'Multiply the route depth by a second signal.'})}>Depth multiplier<select data-field="via"><option value="">Constant</option>${options('outputs',m.via)}</select></label></div></div>
    <div class="modLimits">${range}${number('slew','Slew · ms',m.slew??0,0,3000)}</div>
    <div class="modRead">${cardinality(m.dest)}<output data-polyread="${m.dest}"></output></div></div>`
 }
 modal(title,base+`<div class="modSplit"><div class="modList"><div class="row"><small>Routes · ${indices.length}</small><div class="grow"></div>${btn('addmod','Add route','add','soft')}</div>${list}</div>${editor}</div>`)
 dlg.classList.add('routing')
 dressPanel(dlg,{icon,checkpoint,color:m?wireColor(m.src):'#9fe9c4',symbol:'Modulation',format:(_,x)=>val(param(key),x)})
 dlg.querySelector('.modList [aria-pressed=true]')?.scrollIntoView({block:'nearest'})
}
const patterns=['Arpeggio','Sustain','Repeated','Octaves','Velocity ramp','Impulse','Clear']
function notesFor(i){return i===0?factory().notes[1].filter(n=>n[0]<count(g)):i===1?[[0,36,count(g),.9]]:i===5?[[0,36,1,1]]:i===6?[]:Array.from({length:Math.ceil(count(g)/2)},(_,j)=>[j*2,36+(i===3?12*(j%3):0),1,i===4?(j+1)/Math.ceil(count(g)/2):.8])}
function roll(m){return '<div class="keys"><div style="position:relative;min-width:'+Math.max(580,count(g)*23+46)+'px"><canvas class="wide" data-roll="'+m+'" style="height:'+(m?182:300)+'px"></canvas><div class="cursor" style="position:absolute;top:0;bottom:0;width:1px;background:#fff9;pointer-events:none"></div></div></div>'}
function scratchLoad(name,notes,lanes,next='Custom'){
 confirmLoad({kind:'loop',name,destination:'Scratchpad',replaces:'Current one-bar loop',
   description:lanes?'Replaces scratchpad notes and matching automation. The main sequence stays intact.':'Replaces scratchpad notes only. The main sequence stays intact.',
   apply:()=>update(()=>{
     pattern=next;g.notes[1]=notes;scratchSelection=null
     if(lanes){
       const targets=ports(g,'params')
       g.lanes[1]=lanes.filter(l=>Object.hasOwn(targets,l.dest))
       if(g.lanes[1].length!==lanes.length)toast('Unmatched automation remains in the stored loop.')
     }
   })})
}
import {usageMeters,showUsage} from './usage.js'
const refreshUsage=()=>showUsage(work?display.cpu:0)
setInterval(refreshUsage,500)
function foot(){
 $('footer').innerHTML='<div class="foot">'+btn('drawer','Scratchpad',scratch?'collapse':'unfold',scratch?'active':'ghost',scratch?'Collapse scratchpad':'Expand scratchpad')+btn('scratch','','','switch '+(mode?'active':''),'Toggle audition loop')+'<small>1 BAR LOOP</small><div class="grow"></div>'+usageMeters(help)+(scratch?'<select id="pattern">'+patterns.concat('Custom').map((p,i)=>'<option value="'+i+'" '+(p===pattern?'selected':'')+'>'+p+'</option>').join('')+'</select>'+btn('copy','','duplicate','ghost','Copy first bar from sequence')+btn('stash','','save','ghost','Store scratchpad loop')+'<select id="stash"><option value="">Recall loop</option>'+(g.loops||[]).map((_,i)=>'<option value="'+i+'">Loop '+(i+1)+'</option>').join('')+'</select>':'<small class="hide2">'+(mode?'AUDITION':g.clip?'CLIP':'GENERATIVE')+'</small>')+'</div>'+(scratch?'<div id="scratch"><div class="scratchTools">'+['Draw','Erase','Velocity','Pan'].map(t=>'<button data-do="scratchTool:'+t+'" aria-pressed="'+(t===scratchTool)+'">'+t+'</button>').join('')+'</div>'+roll(1)+'</div>':'')
 refreshUsage()
 if(scratch){$('#scratch').dataset.tool=scratchTool;rollPlot(1)}
}
function composer(){desk(deskApi())}
const base=m=>m?36:oct,rows=m=>m?13:25
function rollPlot(m){
 let el=$('[data-roll="'+m+'"]'),{w,h,c}=plot(el),a=(w-46)/count(g),b=h/rows(m);c.font='10px monospace'
 for(let i=0;i<rows(m);i++){let k=base(m)+rows(m)-1-i;c.fillStyle=roots[k%12].length>1?'#111517':'#282e30';c.fillRect(0,i*b,w,b-.6);c.fillStyle='#b1baba';c.fillText(roots[k%12]+(Math.floor(k/12)-1),8,i*b+b-2)}
 for(let i=0;i<count(g);i++){c.fillStyle=i%beat(g)?'#ffffff12':'#ffffff48';c.fillRect(46+i*a,0,1,h)}
 for(const note of g.notes[m]){let [x,y,l,v,marks={}]=note,top=(rows(m)-1-y+base(m))*b;c.fillStyle=note===scratchSelection?'#ffd186':'rgba(149,245,188,'+(.32+.68*v)+')';c.fillRect(47+x*a,top+1,l*a-2,b-2);c.fillStyle='#194630';c.fillRect(41+(x+l)*a,top+3,2,b-6)
 c.fillStyle='#182924';c.fillText((marks.accent?'> ':'')+(marks.staccato?'•':'')+(marks.slur?'⌒':''),50+x*a,top+b-2)}
}
function newSend(){
 modal('Add effect send','<div class="sendBrowser"></div>')
 const items=Object.entries(stereoFx).map(([k,d])=>({name:d.name,desc:d.description,color:d.color,action:'makeSend:'+k,group:['reverb','syncdelay'].includes(k)?'Space & echo':'Modulation'}))
 items.push({name:'Empty rack',desc:'Build a custom stereo chain.',group:'Utility',action:'makeSend:empty'})
 browser(dlg.querySelector('.sendBrowser'),{items,title:'send effects',scope:'sends'})
}
let insertionChoices
function insertOnCable(index,options){
 const [s,t]=active().wires[index]
 insertionChoices=options
 modal('Insert module','<div class="insertPath">'+esc(nice(s))+' <span>into</span> '+esc(nice(t))+'</div><div class="moduleBrowser"></div>')
 picker(dlg,types,[],btn,esc,'Tone & dynamics',insertionChoices)
}
function applyInsertion(plan){
 if(!plan)return toast('No free, compatible path through this module. Cable unchanged.')
 const {nodes,wires,n,fresh}=plan
 if(update(()=>{
   const graph=active()
   graph.nodes=nodes;graph.wires=wires
   if(fresh)lockDefaults(graph,n)
   if(n.section){folded.delete('sends');folded.delete(n.section)}
   else folded.delete('main')
 })){
   const card=$('[data-id="'+n.id+'"]')
   card?.scrollIntoView({block:'nearest'})
   toast(cname(n.id)+' inserted · '+plan.input+' / '+plan.output)
 }
}
function beginMove(index,side,e){
 const edge=active().wires[index]
 drag={type:'moveCable',edge,index,side,x:e.clientX,y:e.clientY,moved:false,anchor:e.target.closest('.jack')||e.target.closest('[data-edge]')}
}
function moveCable(e,d){
 const rack=$('#rack')
 if(!rack)return cancelPatchDrag()
 if(!d.moved){
   if(Math.hypot(e.clientX-d.x,e.clientY-d.y)<5)return
   d.moved=true
   traceSource(null)
   rack.classList.add('movingEnd')
   rack.style.setProperty('--trace',wireColor(d.edge[0]))
   rack.querySelector('.wire[data-edge="'+d.index+'"]')?.classList.add('lifting')
   for(const jack of rack.querySelectorAll('.jack')){
     let valid=false
     if(jack.classList.contains('out')===(d.side===0)){
       try{valid=!!moveEnd(view(),d.index,d.side,jack.dataset.port)}catch{}
     }
     jack.classList.add(valid?'compatible':'bad')
   }
   d.line=document.createElementNS('http://www.w3.org/2000/svg','path')
   d.line.setAttribute('class','loose')
   d.line.setAttribute('stroke',wireColor(d.edge[0]))
   $('#wires').append(d.line)
 }
 rack.querySelector('.snapped')?.classList.remove('snapped')
 const end=nearestJack(rack,e)?.closest('.jack.compatible')
 end?.classList.add('snapped')
 const fixed=$('[data-port="'+d.edge[1-d.side]+'"]')
 if(!fixed){
   if(d.anchor?.matches('.jack'))d.line.setAttribute('d',cablePath(d.anchor,null,rack.getBoundingClientRect(),d.index,e))
   return
 }
 const box=rack.getBoundingClientRect()
 const path=end&&d.side===0?cablePath(end,fixed,box,d.index):cablePath(fixed,end,box,d.index,e)
 d.line.setAttribute('d',path)
}
function finishMove(e,d){
 if(!d.moved){
   // Let the pointer's native popover dismissal finish before showing a new menu.
   setTimeout(()=>{if(tab==='Rack'&&!cableMenu&&active().wires[d.index]===d.edge)inspectCable(d.index,e)},0)
   return
 }
 if(!$('#rack'))return
 const jack=nearestJack($('#rack'),e)?.closest('.jack.compatible')
 const key=jack?.dataset.port
 choose('')
 if(!key||active().wires[d.index]!==d.edge)return
 const wires=moveEnd(view(),d.index,d.side,key)
 if(wires)update(()=>active().wires=wires)
}
function cancelPatchDrag(){
 const d=drag
 drag=null
 if(d?.type==='transfer')sync()
 if(d?.type==='module')endModuleDrag(d)
 if(d?.type==='depth')finishDepth(d,true)
 choose('')
}
function library(){
 modal('Add module','<div class="moduleBrowser"></div>')
 picker(dlg,types,active().groups,btn,esc,addTo!=='main'||focusPad==='sum'?'Effects':focusPad===null?'Sound sources':'Samples & drums')
}
function download(data,name,type){let a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000)}
async function renderWav(){
 try{await loadBanks(g,work)}catch(e){toast(e.message);return}
 const sr=44100,e=new Ensemble(sr);e.mode=mode;e.set(g);e.running=true
 let n=Math.round(seconds(g)*sr*(mode?1:g.loop?g.loop[1]-g.loop[0]:duration(g)));if(n>sr*300)return toast('Render up to five minutes at once');let l=new Float32Array(n),r=new Float32Array(n);e.render(l,r)
 let b=new ArrayBuffer(44+4*n),v=new DataView(b);for(let [i,s] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])for(let j=0;j<s.length;j++)v.setUint8(i+j,s.charCodeAt(j))
 for(let [i,x] of [[4,36+4*n],[16,16],[24,sr],[28,sr*4],[40,n*4]])v.setUint32(i,x,true)
 for(let [i,x] of [[20,1],[22,2],[32,4],[34,16]])v.setUint16(i,x,true)
 for(let i=0;i<n;i++){v.setInt16(44+i*4,l[i]*32767,true);v.setInt16(46+i*4,r[i]*32767,true)}
 download(b,nameOf(g,'project')+'.wav','audio/wav')
}
const uid=t=>t+'_'+crypto.randomUUID().slice(0,8)
function subset(ids){let has=k=>isExpression(k)||ids.includes(k.split('.')[0]);return {nodes:active().nodes.filter(n=>ids.includes(n.id)),wires:active().wires.filter(([a,b])=>has(a)&&has(b)),mods:active().mods.filter(m=>has(m.src)&&has(m.dest)).map(m=>m.via&&!has(m.via)?{...m,via:''}:m)}}
function insert(v,section){
 let obj=structuredClone(v),names={},bundle=uid('group');for(let n of obj.nodes){let k=n.id;n.id=names[k]=uid(n.t);if(section)n.section=section;else if(section==="")delete n.section
 if(v.name){n.bundle=bundle;n.bundleName=v.name;n.closed=true}else{delete n.bundle;delete n.closed;delete n.bundleName}}
 const remap=k=>isExpression(k)?k:names[k.split('.')[0]]+'.'+k.split('.')[1]
 active().nodes.push(...obj.nodes);active().wires.push(...obj.wires.map(e=>e.map(remap)));active().mods.push(...obj.mods.map(m=>({...m,src:remap(m.src),dest:remap(m.dest),via:m.via?remap(m.via):''})))
}
function loadDocument(next,kind){
 const {padIndex}=next
 checkpoint()
 if(kind==='patch'&&Number.isInteger(padIndex)){
   const patch=next.g.kit.pads[padIndex].patch
   g.kit.pads[padIndex].patch=patch
   dlg.close();selectRack(padIndex);toast('Pad '+pad(padIndex+1)+' loaded · '+patch.name);return
 }
 if(kind==='project'||kind==='patch')focusPad=null
 if(kind==='kit'){g=next.g;dlg.close();selectRack(0);return}
 ;({g,alternate,bank}=next)
 dlg.close()
 resetView()
 if(kind==='project'||kind==='patch')folded.clear()
 if(kind!=='patch'){
   openPiano(true,kind==='drums'?'Drums':'Roll')
   if(kind!=='project')tab='Composer'
   if(kind==='sketch'||kind==='project'){
     mode=0;run=prevRun=false;scratch=false;elapsed=g.loop?.[0]??0;phase=0
   }
 }
 if(kind==='project')tab='Rack'
 draw()
 if(work&&(kind==='project'||kind==='sketch'))work.port.postMessage({mode,run,reset:true})
 toast(labels[kind]+' loaded · '+nameOf(g,kind))
}
function fileDesk(mode,kind=tab==='Composer'?'sketch':focusPad==='sum'?'kit':'patch',padIndex=active()!==g&&Number.isInteger(focusPad)?focusPad:null,patchOnly=false){
 files({g,padIndex,patchOnly,alternate,bank,dialog:dlg,modal,download,commit:loadDocument,renamed:message=>{draw();toast(message)},wav:renderWav},mode,kind)
}
let prevRun=false
document.addEventListener('click',async e=>{
 let b=e.target.closest('[data-do]'),j=e.target.closest('[data-id]')
 if(!b){if(group&&j&&!j.classList.contains('terminal')){let id=j.dataset.id;if(sel.length&&node(sel[0]).section!==node(id).section)return toast('Group modules in one rack at a time.');sel=sel.includes(id)?sel.filter(x=>x!==id):[...sel,id];rack();paint()}
 const cord=e.target.closest('[data-edge]')
 if(cord&&!chosen&&!e.detail)inspectCable(+cord.dataset.edge,e)
 return}
 let [a,k,z]=b.dataset.do.split(':'),i=+k
 if(studioAction(a,k))return
 if(tabs.includes(a)){chosen='';if(tab!==a){main.scrollTop=0;rackScroll=false}tab=a;draw();return}
 if(dlg.open&&!['saveGroup','routes','addmod','rmMod','pickRoute'].includes(a))dlg.close()
 switch(a){
 case 'cancelWire':choose('');break
 case 'rackScroll':
   rackScroll=!rackScroll
   $('#rack').classList.toggle('scrollOnly',rackScroll)
   b.setAttribute('aria-pressed',rackScroll)
   break
 case 'transportMore':
   transportMore=!transportMore;transport();requestDisplay();break
 case 'detailNotes':detailed=!detailed;folded.delete('notes');chosen='';rack();paint();break
 case 'rackMore':{
   const delayed=layout(view()).delayed
   modal('Rack options','<div class="rackOptions">'+btn('group','Group modules','layers','item')+btn('feedback','Feedback boundaries · '+delayed.length,'cable','item')+'</div>');break
 }
 case 'loadMain':fileDesk('open','patch',null,true);break
 case 'loadPad':fileDesk('open','patch',i,true);break
 case 'mainRack':selectRack(null);break
 case 'kitRack':selectRack(Math.min(lastPad,g.drums.length-1));break
 case 'kitBus':selectRack('sum');break
 case 'pad':selectRack(i);break
 case 'listen':renderPad(i);break
 case 'silence':update(()=>g.drums[i].muted=!g.drums[i].muted);break
 case 'isolate':update(()=>g.drums[i].solo=!g.drums[i].solo);break
 case 'jumpRack':{
   if(k==='Drums')selectRack('sum')
   const section=['Main','Drums'].includes(k)?'main':k
   folded.delete(section);if(section!=='main')folded.delete('sends')
   rack();paint()
   $('[data-zone="'+section+'"] .terminal.out')?.scrollIntoView({block:'center',inline:'nearest'})
   break
 }
 case 'localMix':localMix=!localMix;draw();break
 case 'copyPad':copiedPad=structuredClone(g.kit.pads[focusPad]);draw();break
 case 'pastePad':{
   const index=focusPad,value=structuredClone(copiedPad)
   confirmLoad({kind:'pad',name:value.patch.name,destination:'Drum pad '+pad(index+1),replaces:g.kit.pads[index].patch.name,accent:'drum',
     description:'Replaces this pad’s patch, level, pan, gate and choke group. Keeps the beat.',action:'Paste pad',apply:()=>update(()=>{g.kit.pads[index]=value;localMix=hasLocalMix(value.patch)})})
   break
 }
 case 'zoomIn':case 'zoomOut':case 'fit':{
   const n=node(k),v=windowOf(n)
   if(a==='fit'){v.left=0;v.span=1}
   else zoom(n,a==='zoomIn'?2:.5)
   paint();break
 }
 case 'browseSample':sampleLibrary(node(k));break
 case 'mapSample':mapEditor(node(k),{modal,dlg,update,esc,loadFiles,paint});break
 case 'wavFile':{
   const input=document.createElement('input'),n=node(k)
   input.type='file';input.accept='audio/*,.wav';input.multiple=true;input.onchange=()=>loadFiles(n,input.files);input.click();break
 }
 case 'feedback':modal('One-sample boundaries','<p>These connections use the previous sample. Put Unit Delay on a cable to choose where a loop stores its value. Moving panels leaves the signal unchanged.</p>'+layout(view()).delayed.map(([a,b])=>'<p>'+esc(nice(a))+' → '+esc(nice(b))+'</p>').join(''));break
 case 'play':run=!run;await play();break
 case 'stop':run=false;phase=0;elapsed=mode?0:playbackSequence(g).loop?.[0]??0;if(!mode)rewindDesk();await play(true);paint();break
 case 'mute':g.volume=g.volume?0:.65;transport();break
 case 'scratchTool':
   scratchTool=k
   $('#scratch').dataset.tool=k
   for(const el of all('.scratchTools button'))el.setAttribute('aria-pressed',el===b)
   break
 case 'drawer':scratch=!scratch;foot();break
 case 'scratch':if(!mode){prevRun=run;run=true;mode=1;scratch=true}else{run=prevRun;mode=0}draw();await play();break
 case 'stash':update(()=>{g.loops??=[];g.loops.push(structuredClone({notes:g.notes[1],lanes:g.lanes[1]}))});break
 case 'copy':scratchLoad('First bar of the sequence',structuredClone(g.notes[0].filter(n=>n[0]<count(g))));break
 case 'cables':wire=!wire;draw();break
 case 'variations':if(active()!==g)selectRack(null);$('#tracks').classList.toggle('revealed');break
 case 'fold':{
   chosen='';folded.has(k)?folded.delete(k):folded.add(k);rack();paint();break
 }
 case 'mini':node(k).mini=!node(k).mini;chosen='';rack();paint();break
 case 'relink':update(()=>reconnect(active(),k));break
 case 'send':newSend();break
 case 'makeSend':{
   let bus
   if(update(()=>{folded.delete('sends');folded.delete('mix');bus=addSend(active(),0,k);folded.delete(bus)})){
     $('[data-zone="'+bus+'"]').scrollIntoView({block:'nearest'})
     toast('Turn up Send '+bus+' on Instrument or Drums')
   }
   break
 }
 case 'rmsend':case 'rmchannel':chosen='';group=false;sel=[];update(()=>removeChannel(active(),k));break
 case 'channel':folded.delete('mix');update(()=>addChannel(active()));break
 case 'add':addTo=k||'main';folded.delete(addTo);library();break
 case 'splice':applyInsertion(insertionChoices?.[k]);insertionChoices=null;break
 case 'bypass':update(()=>{const n=node(k);if(n.bypass)delete n.bypass;else n.bypass=true});break
 case 'new':{
   const n=make(k,uid(k));if(addTo!=='main')n.section=addTo
   update(()=>{insertEffect(active(),n)
     active().nodes.push(n);lockDefaults(active(),n)})
   $('[data-id="'+n.id+'"]')?.scrollIntoView({block:'nearest'});break
 }
 case 'edit':openScope(k);break
 case 'expand':case 'collapse':update(()=>active().nodes.filter(n=>n.bundle===k).forEach(n=>n.closed=a==='collapse'));break
 case 'dup':update(()=>insert(subset([k])));break
 case 'remove':{
   const rack=active(),belongs=x=>x?.startsWith(k+'.')
   const counts=[['cable',rack.wires.filter(edge=>edge.some(belongs)).length],
     ['modulation route',rack.mods.filter(m=>belongs(m.src)||belongs(m.dest)||belongs(m.via)).length],
     ['automation lane',rack.lanes.flat().filter(l=>belongs(l.dest)).length]]
   const name=cname(k),where=rack===g?'Main instrument':focusPad==='sum'?'Drum bus':'Pad '+pad(focusPad+1)+' · '+rack.name
   const bridge=bridgeEffect(rack,node(k))
   modal('Delete '+name+'?',`<div class="deleteTarget">${icon(node(k).t)}<strong>${esc(name)}</strong><span>${esc(where)}</span></div>
    <p>${bridge?'Reconnect '+esc(nice(bridge[0]))+' → '+esc(nice(bridge[1]))+'. ':''}${counts.some(([,v])=>v)?'This affects '+counts.filter(([,v])=>v).map(([t,v])=>v+' '+t+(v===1?'':'s')).join(', ')+'. ':''}You can undo this change.</p>
    <div class="row"><div class="grow"></div>${btn('close','Cancel')}${btn('deleteModule:'+k,'Delete module','trash','danger')}</div>`)
   dlg.classList.add('deleteDesk')
   dlg.querySelector('.row [data-do=close]').focus()
   break
 }
 case 'deleteModule':case 'unplug':update(()=>{let left=active().nodes.filter(n=>n.id!==k),v=subset(left.map(n=>n.id));const bridge=a==='deleteModule'&&bridgeEffect(active(),node(k))
 if(bridge)v.wires.push(bridge)
 active().wires=v.wires;active().mods=v.mods;if(a==='deleteModule'){for(const gen of [active().generator,...active().generators||[]])for(const [channel,src] of Object.entries(gen||{}))if(src.startsWith(k+'.'))delete gen[channel];active().nodes=left;sel=sel.filter(id=>id!==k);if(active().locks)active().locks=active().locks.filter(x=>!x.startsWith(k+'.'));active().lanes=active().lanes.map(ls=>ls.filter(l=>!l.dest.startsWith(k+'.')))}});break
 case 'group':if(!group){group=true;sel=[];rack();paint();toast('Select modules, then save the group.')}else if(sel.length)modal('Selected modules','<input maxlength="32" id="name" value="My group"> '+btn('saveGroup','Save group','','primary')+'<p>Reuse the selected modules, internal cables and modulation via Add module. The panel exposes each module’s first control. Open it to edit the full graph.</p>');else toast('Choose at least one module');break
 case 'saveGroup':{let name=$('#name').value.trim();if(!name)return;dlg.close();update(()=>{let bundle=uid('group');active().groups.push({name,...structuredClone(subset(sel))});for(let id of sel){let n=node(id);n.bundle=bundle;n.bundleName=name;n.closed=true}});group=false;sel=[];draw();break}
 case 'cancel':group=false;sel=[];rack();paint();break
 case 'insert':update(()=>insert(active().groups[i],addTo==='main'?'':addTo));break
 case 'undo':case 'redo':{
   const h=a==='undo'?undo:redo
   if(h.length){(h===undo?redo:undo).push(snapshot());restore(h.pop());phases={};chosen='';sel=[];draw()}
   break
 }
 case 'files':fileDesk('open');break
 case 'help':modal('Playing Voltaflora','<p>Use Files to open, save or export. Choose Patch for the sound, Sequence for music and timing, or Notes and Drums for a single row. Load project replaces both sound banks and music. Agent text lets you edit the description or download a guide for another agent.</p><p>Press Space to start or pause. Open Piano roll in Note input or choose Sequence. Click a note to select it or empty space to write. Shift-click removes a note or drum hit. Ctrl/⌘-click toggles individual notes. Shift-drag from empty space to select a group. Drag to move a note or draw a length. Right-drag a note up or down for velocity. Pull its right edge to a different key to slide. Use Slide to draw from inside a note or click it to clear its slide.</p><p>Swing in the transport shifts offbeats across the sequence. Use Drums to tap a sound, paint steps and shape velocity or chance underneath. Click a hit to select it. Shift-drag to erase a run. Right-drag a hit vertically to change the active Velocity, Chance, Ratchets or Nudge value. Click either row in the pattern strip to open that bar. Matching numbers on one row share that pattern. Set a number with the arrows or type it. Shift-click a cell or choose × to clear it. Empty trailing bars shrink automatically. Click a bar number to remove that bar from both rows. Duplicate makes an independent copy in the selected cell. Loop bar repeats both rows of the selected bar. Select another bar to move the loop. Turn it off to restore the previous range. Switch between Single bar and the full roll without changing the loop. Drag the loop strip or its ends and double-click it to reset. Click piano keys to preview the current patch. Scratchpad lets you audition a different bar without changing the loop.</p><p>Sequence → Automation follows the same bars as the piano roll. Choose a target or right-click a knob and choose Automate. Drag the ruler to select bars, or hold Shift to snap a shorter range. Repeat links copies through the end. Detach makes one copy independent. Ctrl+D duplicates into the next range. Arm a lane to record its rack control during playback. Scratchpad has its own automation.</p><p>Drag an output to an input or a knob. Hover a knob or output to reveal modulation routes. Drag the colored arc to change depth. Right-click it to edit the curve. Hover a cable to trace it and see the live signal. Right-click the cable or a connected input to map modulation, branch or disconnect. Add an Oscilloscope module from Analysis to monitor a signal. Clicking a cable pins the same controls. A striped ribbon groups matching note signals. Click to separate them, press Esc to regroup, or right-click to choose a signal. Drag a connected input to move its plug. Drag a cable to move its nearest end. Escape cancels. To insert a processor, drag its title onto a cable or choose Insert module in the cable menu. Use the power icon to hear the dry signal. A solid cable carries voices, a dashed cable carries a shared signal.</p><p>Add a send and turn up its knob on Instrument or Drums. Both feed one shared effect after volume and pan. Return controls the combined wet sound. Sends start silent. The first effect starts fully wet. Sync delay uses separate left and right note lengths. A dot means dotted, T means triplet. Patch the last processor into OUT. Each send connects to its matching return automatically. Compatible effects insert before OUT on a single path. Branched paths stay manual. Click a mixer source to jump to its rack. Faders run from silence to +6 dB. Double-click for unity. Mono pan is equal power (−3 dB center). Stereo pan preserves both sides at center and folds them together at the extremes. Pads feed the kit bus, which passes audio directly to Drums when empty. The mixer sums voices automatically. Its output always goes to the speakers.</p><p>Fold a section to hide its wiring. The minus button on a module leaves its sockets in place. Both actions leave the sound unchanged.</p>');break
 case 'disarm':disarm();rack();paint();break
 case 'automate':{
   if(mode&&focusPad!==null)return toast('Turn off Scratchpad to automate the drum rack.')
   const rack=active()
   update(()=>ensureLane(rack,mode,target,count(g)*(mode?1:g.bars)),()=>{showAutomation();tab='Composer';draw()})
   break
 }
 case 'routes':mods('');break
 case 'pickRoute':mods(target,i);break
 case 'addmod':{
   let dest=target||Object.keys(ports(view(),'params'))[0]
   if(!dest){toast('Add a module first');break}
   const src=Object.keys(ports(view(),'outputs')).find(k=>{
     if(domains[ports(view(),'outputs')[k]].structured)return false
   if(active().mods.some(m=>m.dest===dest&&m.src===k))return false
     try{resolve({...view(),mods:active().mods.concat({src:k,dest})});return true}catch{return false}
   })
   if(!src){toast('No unused compatible source. Add a shared source or change scope.');break}
   update(()=>active().mods.push({src,dest,depth:.2,curve:1}));mods(target,active().mods.length-1);break
 }
 case 'rmMod':update(()=>active().mods.splice(i,1));mods();break
 case 'octDown':case 'octUp':oct=clamp(oct+(a==='octUp'?12:-12),0,96);composer();break
 case 'source':update(()=>g.clip=true);break

 }
})
document.addEventListener('focusin',e=>{if(e.target.matches('.inlineName input'))e.target.select()})
document.onchange=async e=>{
 let t=e.target;if(studioChange(t))return
 if(t.id==='laneSource'){laneSource=t.value;chosen='';rack();paint();return}
 if(t.id==='projectName'||t.id==='padTitle'){
   const project=t.id==='projectName',value=t.value.trim()
   if(!value||value===t.defaultValue){t.value=t.defaultValue;return}
   checkpoint()
   if(project)g.projectName=value
   else{
     active().name=active().label=value
     const row=$('.padLine.current .padSelect span')
     if(row)row.textContent=value
   }
   t.value=t.defaultValue=value
   t.parentElement.dataset.help=JSON.stringify({title:value,body:'Click to rename the '+(project?'project':'pad')+'.'})
   sync()
   if(!project){
     const row=$('.padLine.current')
     for(const [cmd,text] of [['listen','Audition '],['pad','Edit pad '+(focusPad+1)+' '],['loadPad','Load patch into pad '+pad(focusPad+1)+' · '],['silence','Mute '],['isolate','Solo ']]){
       const b=row.querySelector('[data-do="'+cmd+':'+focusPad+'"]')
       if(b){b.title=text+value;b.setAttribute('aria-label',text+value)}
     }
     const option=$('#laneSource option[value="pad'+(focusPad+1)+'"]')
     if(option)option.textContent=pad(focusPad+1)+' · '+value
   }
   return
 }
 if(t.dataset.padSetting||t.dataset.padRange){
   const field=t.dataset.padSetting||t.dataset.padRange
   if(!t.value){t.value=t.defaultValue;t.dispatchEvent(new Event('input',{bubbles:true}));return}
   const value=t.tagName==='SELECT'?+t.value:clamp(Math.round(+t.value),+t.min,+t.max)/(+t.dataset.scale||1)
   if(t.tagName==='INPUT'){
     const parent=t.closest('.padParam')
     for(const input of parent.querySelectorAll('input'))input.value=input.defaultValue=String(Math.round(value*+t.dataset.scale))
     t.dispatchEvent(new Event('input',{bubbles:true}))
   }
   return update(()=>g.kit.pads[focusPad][field]=value,()=>{sync();paint()})
 }
 if(t.dataset.time){
   const key=t.dataset.time
   checkpoint();setKnob(key,norm(param(key),+t.value))
   $('[data-time="'+key+'"]')?.focus({preventScroll:true})
   return
 }
 if(['beats','unit'].includes(t.id)){
   update(()=>{anchorAutomation(g);g.meter[t.id==='beats'?0:1]=+t.value;expand(g)})
   if(g.notes[1].some(n=>n[0]>=count(g))||g.notes[0].some(n=>n[0]>=count(g)*g.bars)||Object.values(g.patterns?.bank||{}).some(ns=>ns.some(n=>n[0]>=count(g)))||Object.values(g.drumPatterns?.bank||{1:g.drums}).some(rows=>rows.some((row,i)=>row.hits.some(v=>v>=ticks(g)*(g.drums[i].bars||1)))))toast('Events beyond this bar are preserved and silent.')
 }
 if(t.id==='bpm')update(()=>g.bpm=clamp(+t.value,35,250))
 if(t.id==='stash'&&t.value!==''){
   const i=+t.value,x=structuredClone(g.loops[i]);t.value=''
   return scratchLoad('Loop '+(i+1),x.notes,x.lanes)
 }
 if(t.id==='pattern'&&t.value<patterns.length){
   const i=+t.value;t.value=String(patterns.includes(pattern)?patterns.indexOf(pattern):patterns.length)
   return scratchLoad(patterns[i],notesFor(i),null,patterns[i])
 }
 if(t.dataset.field&&t.type!=='range'){
   const k=t.dataset.field,m=active().mods[t.closest('.lane').dataset.mod]
   let value=t.value
   if(k==='curve'&&value==='drawn')return
   if(t.type==='number'){
     value=clamp(Math.round(+value),+t.min,+t.max)
     if(k==='low'||k==='high'){
       value/=127
       if(k==='low'&&value>=(m.high??1)||k==='high'&&value<=(m.low??0)){toast('Min must be below Max');mods();return}
     }
   }
   update(()=>{if(k==='curve')delete m.transfer;m[k]=k==='curve'?+value:value});mods()
 }
}
document.oninput=e=>{let t=e.target
 if(t.dataset.padRange||t.dataset.padSetting&&t.type==='number'){
   const field=t.closest('.padParam'),range=field.querySelector('[type=range]'),value=field.querySelector('[type=number]')
   if(t===range)value.value=range.value
   else if(t.value)range.value=t.value
   range.style.setProperty('--pos',100*(+range.value-range.min)/(range.max-range.min)+'%')
   return
 }
 if(t.dataset.setting&&t.type==='range'){setStudio(t);return}
 if(t.id==='baseline'){setKnob(target,+t.value);$('#val').textContent=val(param(target),+t.value)}
 if(t.id==='volume'){g.volume=t.value/100;$('#vol').textContent=t.value+'%';sync()}
 if(t.dataset.field==='depth'){active().mods[t.closest('.lane').dataset.mod].depth=t.value/100;t.nextElementSibling.textContent=t.value+'%';$('#routeDepth').textContent=t.value+'%';sync();let key=active().mods[t.closest('.lane').dataset.mod].dest,el=$('[data-knob="'+key+'"]');if(el)el.outerHTML=knob(node(key.split('.')[0]),key.split('.')[1]);refreshDepths()}}
function setKnob(key,v){
 scratchStore.schedule()
 let [id,k]=key.split('.'),n=node(id);n.p[k]=n.t==='sampler'&&['Start','End'].includes(k)?trim(n,k,v):clamp(v);let l=active().lanes[mode].find(l=>l.dest===key&&l.on);if(writing(l)&&run&&(!mode||focusPad===null)){const total=count(g)*(mode?1:g.bars);recordPoint(l,total,q(clipPos()*total),n.p[k]);sync()}else if(l){toast('Base changed · automation still reading');sync()}else publisher.knob(work,id,k,n.p[k],active()===g?null:focusPad);const control=$('[data-knob="'+key+'"]');if(control?.classList.contains('fader')){
   const x=n.p[k],label=faderLabel(x)
   control.querySelector('.cap').style.bottom=x*100+'%'
   control.querySelector('b').textContent=label
   control.setAttribute('aria-valuenow',(100*x).toFixed(3));control.setAttribute('aria-valuetext',label)
 }else if(control){control.outerHTML=knob(n,k);refreshDepths()}$('[data-do=undo]').disabled=false;paint()
}
function choose(k){
 routeOverlay($('#rack'),active().mods,null,wireColor)
 $('#rack')?.classList.remove('movingEnd')
 traceSource(null)
 chosen=k
 if(k&&globalThis.matchMedia?.('(pointer:coarse)').matches)toast('Tap an input or dial to connect. Tap the output again to cancel.')
 let type=ports(view(),'outputs')[k]
 for(let j of all('.jack')){j.classList.remove('bad','compatible','snapped');if(k&&!j.classList.contains('out')){
   const dest=j.dataset.port
   let ok=ports(view(),'inputs')[dest].includes(type)
   if(ok)try{resolve({...view(),wires:active().wires.filter(e=>e[1]!==dest).concat([[k,dest]])})}catch{ok=false}
   j.classList.add(ok?'compatible':'bad')
 }}
 cables()
}
function connect(el){
 let j=el.closest('[data-port]'),k=el.closest('[data-knob]')?.dataset.knob,s=chosen;if(!s)return
 choose('')
 if(k){if(update(()=>active().mods.push({src:s,dest:k,depth:.2,curve:1})))toast('Mapped to '+nice(k));return}
 if(!j||j.classList.contains('out'))return
 let dest=j.dataset.port,edges=active().wires.filter(e=>e[1]!==dest).concat([[s,dest]])
 try{validate({...view(),wires:edges});wire=true;update(()=>{
   active().wires=edges
 })}catch(e){toast(e.message)}
}
function xy(e,el){let b=el.getBoundingClientRect();return [clamp((e.clientX-b.x)/b.width),clamp((e.clientY-b.y)/b.height)]}
function cell(e,el,m){let [x,y]=xy(e,el);return [(x*el.clientWidth-46)/(el.clientWidth-46)*count(g),base(m)+rows(m)-1-Math.floor(y*rows(m))]}
function lfoPoint(e,el){let [x,y]=xy(e,el);node(el.dataset.display).curve[Math.round(x*(node(el.dataset.display).curve.length-1))]=1-y*2;sync();paint()}
document.onpointerdown=e=>{
 let el=e.target,j=el.closest('.jack'),k=el.closest('[data-knob]')?.dataset.knob
 if(el.dataset.time)return
 const arc=el.closest('.depthArc')
 if(arc&&!e.button&&!chosen&&!dlg.open)return startDepth(arc,e)
 if(el.dataset.response!==undefined){
   if(e.button)return
   e.preventDefault()
   const menu=dlg.querySelector('[data-field="curve"]')
   if(!menu.querySelector('[value="drawn"]'))menu.add(new Option('Drawn','drawn'))
   menu.value='drawn'
   checkpoint();el.setPointerCapture(e.pointerId);drag={type:'transfer',i:+el.dataset.response,el};drawTransfer(e);return
 }
 if(el.id==='detail'){detailDown(e,el);return}
 if(dlg.open&&el.type==='range')checkpoint()
 if(!dlg.open&&el.dataset.roll!==undefined&&[0,2].includes(e.button)){
   const m=+el.dataset.roll,[x,y]=cell(e,el,m)
   const tool=m&&$('.scratchTools')?.offsetWidth?scratchTool:'Draw'
   if(tool==='Pan')return
   e.preventDefault()
   if(x<0||x>=count(g))return
   const notes=g.notes[m]
   let n=notes.find(a=>x>=a[0]&&x<a[0]+a[2]&&a[1]===y)
   if((e.shiftKey||tool==='Erase')&&!e.button){
     if(n)update(()=>{notes.splice(notes.indexOf(n),1);scratchSelection=null;pattern='Custom'})
     return
   }
   const added=!n
   if(added&&(e.button||tool==='Velocity'))return
   if(added){
     checkpoint();pattern='Custom'
     n=[Math.floor(x),y,1,.85];notes.push(n);sync()
   }
   scratchSelection=n
   el.setPointerCapture(e.pointerId)
   drag={type:'roll',el,m,n,added,x,y,start:n[0],v:n[3],top:e.clientY,resize:added||x>n[0]+n[2]-.22,vel:e.button===2||tool==='Velocity'}
   rollPlot(m);return
 }
 if(e.button||dlg.open||group&&el.closest('article'))return
 if(chosen&&(k||j&&!j.classList.contains('out'))){connect(el);return}
 const title=el.closest('[data-move-module]')
 if(title&&!el.closest('button,input,select,[data-do]')){
   e.preventDefault()
   title.setPointerCapture(e.pointerId)
   drag={type:'module',n:node(title.closest('[data-id]').dataset.id),x:e.clientX,y:e.clientY,title}
   return
 }
 const edgeEl=el.closest('[data-edge]')
 if(edgeEl&&!chosen){
   e.preventDefault()
   const i=+edgeEl.dataset.edge
   if(edgeEl.dataset.ribbon){
     openRibbon=ribbons(active().wires).get(i).key
     highlightCable(null);cables();return
   }
   const dist=key=>{
     const r=$('[data-port="'+key+'"] i').getBoundingClientRect()
     return Math.hypot(r.x+r.width/2-e.clientX,r.y+r.height/2-e.clientY)
   }
   const [a,b]=active().wires[i]
   return beginMove(i,dist(a)<dist(b)?0:1,e)
 }
 if(j){e.preventDefault();let s=j.dataset.port
 if(j.classList.contains('out')&&e.shiftKey){
   const cables=active().wires.filter(([src])=>src===s)
   if(cables.length===1)return beginMove(active().wires.indexOf(cables[0]),0,e)
   if(cables.length>1)return toast('Drag the individual cable near this output to move its source.')
 }
 if(j.classList.contains('out')){if(s===chosen){choose('');return}choose(s);drag={type:'wire',x:e.clientX,y:e.clientY}}
 else{let a=active().wires.find(e=>e[1]===s);if(a)beginMove(active().wires.indexOf(a),1,e);else toast('Start from a colored output socket.')}return}
 if(chosen&&!el.closest('.rackNav')&&(e.pointerType!=='touch'||el.closest('button')))choose('')
 if(el.matches('.sampler canvas[data-display]')){
   const n=node(el.dataset.display),action=wavePoint(el,n,e),v=windowOf(n)
   e.preventDefault();el.setPointerCapture(e.pointerId)
   drag={type:'wave',action,n,el,start:n.p[action],left:v.left,x:xy(e,el)[0]}
   if(action==='overview')waveMove(drag,e)
   return
 }
 if(el.dataset.config){e.preventDefault();mods(k);return}
 if(k&&el.closest('.fader')){
   e.preventDefault();checkpoint()
   const f=el.closest('.fader'),r=f.querySelector('.throw').getBoundingClientRect()
   f.focus({preventScroll:true});f.setPointerCapture(e.pointerId)
   let v=node(k.split('.')[0]).p[k.split('.')[1]]
   if(el.closest('.throw')&&!el.closest('.cap')&&e.detail<2){
     v=clamp((r.bottom-e.clientY)/r.height);if(Math.abs(v-unity)<.012)v=unity
     setKnob(k,v)
   }
   drag={type:'fader',k,y:e.clientY,v,height:r.height};return
 }
 if(k){e.preventDefault();checkpoint();drag={type:'knob',k,y:e.clientY,v:node(k.split('.')[0]).p[k.split('.')[1]]};return}
 if(el.dataset.display&&special.includes(node(el.dataset.display).t)){openEditor(el.dataset.display);return}
 if(el.type==='range')checkpoint()


}
function drawTransfer(e){
 const {el,i}=drag,m=active().mods[i],r=el.getBoundingClientRect()
 let x=clamp(((e.clientX-r.left)*132/r.width-6)/120),y=clamp((34-(e.clientY-r.top)*68/r.height)/26,-1,1)
 const type=ports(view(),'outputs')[m.src]
 const [lo,hi]=domains[type].range
 x=clamp(Math.abs(response(lo+x*(hi-lo),type,{...m,curve:1,transfer:null})))
 const index=Math.round(x*32),start=drag.prev??index
 m.transfer??=Array.from({length:33},(_,j)=>(j/32)**m.curve)
 const old=m.transfer[start]
 for(let j=Math.min(start,index);j<=Math.max(start,index);j++)m.transfer[j]=start===index?Math.abs(y):old+(Math.abs(y)-old)*(j-start)/(index-start)
 drag.prev=index
}
document.onpointermove=e=>{
 if(!drag&&e.target.matches?.('.sampler canvas[data-display]')){
   const el=e.target,action=wavePoint(el,node(el.dataset.display),e)
   el.style.cursor=action==='pan'?'grab':action==='overview'?'pointer':'ew-resize'
 }
 if(drag?.type==='wave')return waveMove(drag,e)
 let d=drag;if(!d)return
 if(d.type==='depth')return changeDepth(d,e)
 if(d.type==='module')return dragModule(d,e)
 if(d.type==='moveCable')return moveCable(e,d)
 if(d.type==='wire')cables(e)
 if(d.type==='fader'){
   const v=d.v+(d.y-e.clientY)/(d.height*(e.shiftKey?8:1))
   setKnob(d.k,!e.shiftKey&&Math.abs(v-unity)<.012?unity:v)
 }
 if(d.type==='knob')setKnob(d.k,d.v+(d.y-e.clientY)/(e.shiftKey?800:145))
 if(d.type==='transfer')drawTransfer(e)
 if(d.type==='detail')detailMove(e,d.el)
 if(d.type==='roll'){let [x,y]=cell(e,d.el,d.m),n=d.n;if(!d.moved){
   if((d.vel||Math.abs(x-d.x)<.08)&&Math.abs(e.clientY-d.top)<3)return
   if(!d.added)checkpoint()
   d.moved=true;pattern='Custom'
 }
 if(d.vel)n[3]=clamp(d.v+(d.top-e.clientY)/110,.05,1)
 else if(d.resize)n[2]=clamp(Math.ceil(x)-n[0],1,count(g)-n[0])
 else {n[0]=clamp(d.start+Math.round(x-d.x),0,Math.max(0,count(g)-n[2]));n[1]=clamp(y,base(d.m),base(d.m)+rows(d.m)-1)}
 rollPlot(d.m);sync()}
}
document.onpointerup=e=>{
 let d=drag;drag=null;if(!d)return
 if(d.type==='depth')return finishDepth(d,false)
 if(d.type==='module')return dropModule(d,e)
 if(d.type==='moveCable')return finishMove(e,d)
 if(d.type==='wire'){if(Math.hypot(d.x-e.clientX,d.y-e.clientY)>6)connect(nearestJack($('#rack'),e)||document.body);else cables()}
 if(d.type==='knob'&&/^(sampler|membrane|cavity).*\.(Mode|Geometry|Shape)$/.test(d.k))draw()
 if(d.type==='knob'||d.type==='fader')routeOverlay($('#rack'),active().mods,document.elementFromPoint(e.clientX,e.clientY),wireColor)
 if(d.type==='transfer'){sync();mods()}
 if(d.type==='detail'){showDetail();paint()}
 if(d.type==='roll'&&(d.added||d.moved)){sync();if($('#pattern'))$('#pattern').value='Custom'}
}
// A native scroll also sends pointercancel. Keep a tapped source armed across scrolls.
document.onpointercancel=()=>{if(drag)cancelPatchDrag()}
window.addEventListener('blur',()=>{if(['moveCable','depth','wire','module'].includes(drag?.type))cancelPatchDrag()})
document.ondblclick=e=>{
 if(e.target.closest('.depthArc'))return
 if(e.target.matches('.sampler canvas[data-display]')){
   const v=windowOf(node(e.target.dataset.display));v.left=0;v.span=1;paint();return
 }
 let k=e.target.closest('[data-knob]')?.dataset.knob;if(k){let d=param(k);setKnob(k,norm(d,d[2]))}}
document.oncontextmenu=e=>{
 const arc=e.target.closest('.depthArc')
 if(arc){e.preventDefault();return editRoute(arc)}
 const cord=e.target.closest('[data-edge]'),input=e.target.closest('.jack:not(.out)')
 if(cord||input){
   const i=cord?+cord.dataset.edge:active().wires.findIndex(([,t])=>t===input.dataset.port)
   if(i>=0){e.preventDefault();inspectCable(i,e);return}
 }
 if(e.target.dataset.roll!==undefined)e.preventDefault()
 let k=e.target.closest('[data-knob]')?.dataset.knob
 if(k){e.preventDefault();mods(k)}
}
function clearDrop(){
 for(const x of all('.dropYes,.dropNo,.reorderTarget,.reorderAfter'))x.classList.remove('dropYes','dropNo','reorderTarget','reorderAfter')
}
function visibleCards(card){
 return [...card.parentElement.querySelectorAll(':scope > article[data-id]')].map(el=>node(el.dataset.id))
}
function dragModule(d,e){
 if(!d.badge){
   if(Math.hypot(e.clientX-d.x,e.clientY-d.y)<5)return
   if(chosen)choose('')
   traceSource(null)
   const rack=$('#rack')
   rack.classList.add('moduleDrag')
   routeOverlay(rack,active().mods,null,wireColor)
   d.badge=document.createElement('span')
   d.badge.className='dragBadge'
   document.body.append(d.badge)
 }
 d.badge.style.transform='translate('+(e.clientX+12)+'px,'+(e.clientY+14)+'px)'
 // Pointer capture keeps delivery stable. Hit-test the actual drop location.
 const target=document.elementFromPoint(e.clientX,e.clientY)
 const cord=target?.closest('[data-edge]'),card=target?.closest('article[data-id]')
 const i=cord&&!fixed.includes(d.n.t)?+cord.dataset.edge:null
 const rect=card?.getBoundingClientRect(),after=!!rect&&e.clientX>rect.left+rect.width/2
 if(i===d.index&&card===d.card&&after===d.after)return
 d.after=after
 clearDrop()
 d.index=i;d.card=card
 d.badge.textContent=cname(d.n.id)
 if(i!==null){
   const ok=insertion(view(),i,d.n)
   $('.wire[data-edge="'+i+'"]')?.classList.add(ok?'dropYes':'dropNo')
   d.badge.textContent=ok?'Insert '+cname(d.n.id):'Incompatible cable'
 }else if(card&&card.dataset.id!==d.n.id&&node(card.dataset.id)?.section===d.n.section){
   card.classList.add(after?'reorderAfter':'reorderTarget')
 }
}
function endModuleDrag(d){
 clearDrop()
 d.badge?.remove()
 $('#rack')?.classList.remove('moduleDrag')
}
function dropModule(d,e){
 dragModule(d,e)
 const {n,index,card}=d,id=card?.dataset.id
 endModuleDrag(d)
 if(!d.badge||node(n.id)!==n)return
 if(index!=null)return applyInsertion(insertion(view(),index,n))
 if(id&&n.id!==id&&node(id)?.section===n.section)update(()=>{
   reorder(active().nodes,visibleCards(card),n,node(id),d.after)
 })
}
document.ondragover=e=>{if(e.target.closest('.sampler'))e.preventDefault()}
document.ondrop=e=>{
 const id=e.target.closest('[data-id]')?.dataset.id
 if(id&&node(id)?.t==='sampler'&&e.dataTransfer.files.length){e.preventDefault();loadFiles(node(id),e.dataTransfer.files)}
}
document.addEventListener('dblclick',e=>{
 const handle=e.target.closest('.terminal [data-move-module]')
 if(handle)update(()=>delete node(handle.closest('article').dataset.id).rackSlot)
})
document.onkeydown=e=>{
 if(e.target.matches('.terminal [data-move-module]')&&['ArrowLeft','ArrowRight'].includes(e.key)){
   e.preventDefault()
   const card=e.target.closest('article'),n=node(card.dataset.id),list=visibleCards(card)
   const right=e.key==='ArrowRight',next=list[list.indexOf(n)+(right?1:-1)]
   if(next)update(()=>reorder(active().nodes,list,n,next,right))
   $('[data-id="'+n.id+'"] [data-move-module]')?.focus({preventScroll:true})
   return
 }
 if(e.key==='Escape'&&openRibbon&&!drag&&!chosen&&!cableMenu&&!dlg.open){openRibbon=null;cables();return}
 if(drag&&['moveCable','depth','wire','module'].includes(drag.type)){
   if(e.key==='Escape'){e.preventDefault();cancelPatchDrag()}
   return
 }
 if(e.target.matches('.depthArc')){
   const arc=e.target,m=active().mods[arc.dataset.depth]
   if(['Enter','ContextMenu'].includes(e.key)){e.preventDefault();return editRoute(arc)}
   if(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Home','End'].includes(e.key)){
     e.preventDefault();checkpoint()
     const up=['ArrowUp','ArrowRight'].includes(e.key)
     m.depth=e.key==='Home'?-1:e.key==='End'?1:clamp(m.depth+(up?1:-1)*(e.shiftKey?.01:.05),-1,1)
     const info=JSON.parse(arc.dataset.help);info.tag=percent(m.depth);arc.dataset.help=JSON.stringify(info)
     refreshDepths();sync();toast(nice(m.src)+' · '+percent(m.depth));return
   }
 }
 if(e.target.matches('.wire')&&['Enter',' ','ContextMenu'].includes(e.key)){
   e.preventDefault();if(!e.repeat)inspectCable(+e.target.dataset.edge,e);return
 }
 if(e.target.matches('.inlineName input,.padParam input[type=number]')&&['Escape','Enter'].includes(e.key)){
   if(e.key==='Escape'){
     e.target.value=e.target.defaultValue
     e.target.dispatchEvent(new Event('input',{bubbles:true}))
   }
   e.preventDefault();e.target.blur();return
 }
 if(dlg.open&&e.code==='Space'&&!['SELECT','INPUT','TEXTAREA'].includes(e.target.tagName)){e.preventDefault();if(!e.repeat){run=!run;play()}return}
 if(dlg.open||['INPUT','SELECT'].includes(e.target.tagName))return
 if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();fileDesk('save');return}
 if(e.target.matches('canvas[role=button][data-display]')&&['Enter',' '].includes(e.key)){e.preventDefault();openEditor(e.target.dataset.display);return}
 if(tab==='Composer'&&deskKeys(e)){e.preventDefault();return}
 let key=e.target.dataset.knob
 if(key&&e.key==='Enter'){mods(key);return}
 if(key&&(e.target.classList.contains('fader')||param(key)[3]==='sendGain')&&['Home','End','ArrowUp','ArrowDown'].includes(e.key)){
   e.preventDefault();checkpoint()
   const send=param(key)[3]==='sendGain',x=node(key.split('.')[0]).p[key.split('.')[1]],db=send?60*Math.log10(x):6+80*Math.log10(x)
   const next=db+(e.key==='ArrowUp'?1:-1)*(e.shiftKey?.1:1)
   const position=db=>send?10**(db/60):faderPosition(10**(db/20))
   setKnob(key,e.key==='Home'?0:e.key==='End'?1:!x&&e.key==='ArrowUp'?position(-80):next< -80?0:position(next))
   $('[data-knob="'+key+'"]').focus()
   return
 }
 if(key&&['ArrowUp','ArrowDown'].includes(e.key)){
 e.preventDefault();checkpoint();let d=param(key),v=node(key.split('.')[0]).p[key.split('.')[1]]
 setKnob(key,v+(e.key==='ArrowUp'?1:-1)*(d[4]?1/(d[1]-d[0]):.01))
 $('[data-knob="'+key+'"]').focus()
 }
 if(e.key==='Escape')choose('')
 if(e.code==='Space'){e.preventDefault();if(!e.repeat)$('[data-do=play]').click()}
 if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();$(e.shiftKey?'[data-do=redo]':'[data-do=undo]').click()}
}
window.onresize=()=>{routeOverlay($('#rack'),active().mods,null,wireColor);cables();paint();all('[data-roll]').forEach(el=>rollPlot(+el.dataset.roll))}
import {recovery} from './recovery.js'
const scratchStore=recovery(()=>({g,alternate,bank}),toast)
const restored=scratchStore.read()
if(restored){
 ;({g,alternate,bank}=restored)
 elapsed=g.loop?.[0]??0
 pattern='Custom'
}
bindHints((tip,el)=>{
 if(!el.dataset.ribbon)return watchCable(tip,+el.dataset.edge)
 const keys=el.dataset.ribbon.split(',').map(i=>active().wires[i][0])
 const fields=tip.querySelectorAll('.hintFields dd')
 const refresh=()=>fields.forEach((field,i)=>{
   const key=keys[i],name=key.split('.')[1],v=signals[key]??0
   const reading=key.startsWith('note.')?$('[data-value="'+name+'"]')?.textContent:null
   field.textContent=!activeDisplay()?'–':reading??(name==='Pitch'?pitchLabel(v):name==='Velocity'?Math.round(v*127):v?'High':'Low')
 })
 refresh()
 const timer=setInterval(refresh,60)
 return ()=>clearInterval(timer)
})
initLocks(g);draw();scratchStore.baseline()
window.addEventListener('pagehide',scratchStore.flush)
document.addEventListener('visibilitychange',()=>{if(document.hidden)scratchStore.flush()})
requestAnimationFrame(animate)
new ResizeObserver(()=>cables()).observe(main)
new ResizeObserver(()=>document.body.style.setProperty('--scratchHeight',$('footer').offsetHeight+'px')).observe($('footer'))

function macroAlias(k){
 const [id,port]=k.split('.'),n=node(id)
 return n?.t==='macro'?' · '+esc(n.names['ABCD'.indexOf(port)]):''
}
function studio(title,body){
 modal(title,body)
 dlg.classList.add('studio')
}
function resetView(){
 chosen='';group=false;sel=[];signals={};phases={};effective={};traces={};pattern='Custom';scratchSelection=null
}
function openEditor(id){
 detail=id;selected=-1;point=1;netMode='Disturb';showDetail()
}
function showDetail(){
 const n=node(detail)
 let content=editor(n,btn,netMode,point)
 if(n.t==='macro'){
   content+='<h3>Macro banks</h3>'+active().nodes.filter(a=>a.t==='macro').map(a=>btn('bankedit:'+a.id,esc(cname(a.id)),'',a===n?'active':'')).join('')+btn('newbank','+ Bank')
   for(const [i,name] of n.names.entries()){
     const src=n.id+'.'+'ABCD'[i]
     content+='<div class="row wrap"><strong>'+esc(name)+'</strong>'+active().mods.filter(m=>m.src===src||m.via===src).map(m=>btn('bankmap:'+m.dest,esc(nice(m.dest))+(m.via===src?' · depth':' '+Math.round(m.depth*100)+'%'))).join('')+'</div>'
   }
 }
 studio(types[n.t].name,content)
 dress(n)
 if(n.t==='mycelium')dlg.classList.add('networkEditor')
 paintDetail()
}
function paintDetail(){
 if(!$('#detail')||!node(detail))return
 panelDisplay($('#detail'),node(detail),true)

}
function studioAction(a,k){
 const n=node(detail)
 switch(a){
 case 'voice':studio('Instrument voices',settings(view(),btn));dress();break
 case 'compare':compare(g,alternate,dlg,studio,update,sync,checkpoint);dlg.onclose=()=>draw();break
 case 'bankmap':mods(k);break
 case 'bankedit':openEditor(k);break
 case 'newbank':{const id=uid('macro');if(update(()=>active().nodes.push(make('macro',id))))openEditor(id);break}
 case 'topology':update(()=>{n.edges=k==='clear'?[]:Array.from({length:31},(_,i)=>[k==='star'?0:i,i+1]);if(k==='mesh')for(let i=0;i<24;i++)n.edges.push([i,i+8])});showDetail();break
 case 'resolution':update(()=>{const old=n.curve;n.curve=Array.from({length:+k},(_,i)=>old[Math.round(i*(old.length-1)/(k-1))])});showDetail();break
 case 'invert':case 'smooth':update(()=>{if(a==='invert')n.curve=n.curve.map(x=>-x);else n.curve=n.curve.map((x,i,arr)=>(2*x+(arr[i-1]??x)+(arr[i+1]??x))/4)});showDetail();break
 case 'linear':update(()=>{delete active().mods[+k].transfer;active().mods[+k].curve=1});mods();break
 case 'bank':if(k!==bank){
   const old=patchOf(g)
   const next=prepare(g,{voltaflora:1,kind:'patch',name:(alternate||old).name,patch:alternate||old},old,k)
   checkpoint();g=next.g;alternate=old;bank=k;resetView();draw()
 }break
 case 'cloneBank':checkpoint();alternate=patchOf(g);sync();toast('Copied '+bank+' to '+(bank==='A'?'B':'A'));break
 case 'mutate':studio('Constrained mutation',mutation(g,variation,btn));break
 case 'lockall':case 'unlock':update(()=>g.locks=a==='unlock'?[]:Object.keys(ports(g,'params')));studio('Constrained mutation',mutation(g,variation,btn));break
 case 'vary':dlg.close();update(()=>{alternate??=patchOf(g);g.variations??=[];g.variations.unshift(Object.fromEntries(g.nodes.map(n=>[n.id,{...n.p}])));g.variations.length=Math.min(12,g.variations.length);randomize(g,variation)});toast('Variation applied to '+g.label);break
 case 'detail':openEditor(k);break
 case 'network':netMode=k;selected=-1;showDetail();break
 case 'ring':case 'reseed':update(()=>n.edges=initial('mycelium').edges.slice(0,a==='ring'?32:44));selected=-1;showDetail();break
 case 'dropPoint':
   if(n.points.length<=3)break
   update(()=>{n.points.splice(point,1);if(n.sustain>=point)n.sustain=Math.max(1,n.sustain-1);n.loop=Math.min(n.loop-(n.loop>=point?1:0),n.sustain-1);point=1})
   showDetail();break
 default:return false
 }
 return true
}
function setStudio(el){
 let [id,key]=el.dataset.setting.split('.')
 let value=el.value==='true'?true:el.value==='false'?false:el.value!==''&&Number.isFinite(+el.value)?+el.value:el.value
 if(el.nextElementSibling?.tagName==='OUTPUT')el.nextElementSibling.textContent=value
 const n=node(detail)
 if(id==='variation'){variation=value;return}
 if(id==='param'){
   n.p[key]=value
   publisher.knob(work,n.id,key,value,active()===g?null:focusPad)
   let el=$('[data-knob="'+n.id+'.'+key+'"]')
   if(el)el.outerHTML=knob(n,key)
   refreshDepths()
 }else{
   if(id==='weight')n.edges[key][2]=value
   else if(id==='tune'){n.tuning??={};n.tuning[key]=value}
   else if(id==='curve')n.points[point][2]=value
   else{
    const to=id==='node'?n:id==='settings'?active().settings:id==='bus'?g.bus:[g,...g.layers].find(x=>x.track===id)
    to[key]=value
    if(key==='sustain')n.loop=Math.min(n.loop,n.sustain-1)
   }
   sync()
 }
 strip();paintDetail();paint()
}
function studioChange(t){
 if(t.dataset.setting==='distribution'){update(()=>g.distribution=t.value);return true}
 if(t.dataset.limit){checkpoint();active().limits??={};const a=active().limits[t.dataset.limit]??=[0,100],j=+t.dataset.end;t.value=a[j]=clamp(+t.value,j?a[0]:0,j?100:a[1]);return true}
 if(t.dataset.setting?.startsWith('scope.')){
   const key=t.dataset.setting.split('.')[1]
   const value=['scope','domain'].includes(key)?t.value:key==='all'?t.value==='true':key==='cents'?clamp(Math.round(+t.value),0,100):Number(t.value)
   const n=node(scopeId),next={...n}
   if(['count','cents'].includes(key))next.local={count:1,cents:10,...n.local,[key]:value}
   else next[key]=value
   try{validate({...view(),nodes:active().nodes.map(x=>x===n?next:x)})}
   catch(e){openScope(scopeId);$('#scopeError').textContent=e.message;return true}
   update(()=>Object.assign(n,next));openScope(scopeId)
   return true
 }

 if(t.id==='trackName'){checkpoint();active().label=t.value.trim()||'Instrument';if(active()!==g)active().name=active().label;strip();return true}
 if(t.dataset.lock){checkpoint();active().locks=t.checked?[...active().locks,t.dataset.lock]:active().locks.filter(x=>x!==t.dataset.lock);return true}
 if(t.dataset.macro){checkpoint();node(detail).names[+t.dataset.macro]=t.value.trim()||'ABCD'[+t.dataset.macro];draw();return true}
 if(t.dataset.setting){
  if(t.type!=='range'){checkpoint();setStudio(t);if(t.dataset.setting.startsWith('node.'))showDetail();if(t.dataset.setting.startsWith('settings.'))draw()}
  return true
 }
 return false
}
function detailDown(e,el){
 const n=node(detail),[x,y]=xy(e,el)
 if(n.t==='mycelium'){
   let idx=-1,best=23
   for(let i=0;i<32;i++){
     const [a,b]=coord(i),dist=Math.hypot((a-x)*el.clientWidth,(b-y)*el.clientHeight)
     if(dist<best){idx=i;best=dist}
   }
   if(idx<0)return
   if(netMode==='Disturb'){
     selected=idx
     if(!run){run=true;play().then(()=>work?.port.postMessage({disturb:[detail,idx,focusPad]}))}
     else work?.port.postMessage({disturb:[detail,idx,focusPad]})
   }else if(netMode==='Pickup'){update(()=>n.pickup=idx);showDetail()}
   else if(selected<0)selected=idx
   else if(selected===idx)selected=-1
   else{
     const edge=n.edges.findIndex(pair=>pair.includes(selected)&&pair.includes(idx))
     update(()=>edge>=0?n.edges.splice(edge,1):n.edges.push([selected,idx]))
     selected=-1;showDetail()
   }
   paintDetail();return
 }
 if(n.t!=='mseg'&&!(n.t==='lfo'&&n.mode==='Draw'))return
 checkpoint()
 if(n.t==='mseg'){
   const pts=n.points
   point=pts.findIndex(p=>Math.abs(p[0]-x)<.023)
   if(point<0){
     if(pts.length>=64){point=1;return}
     point=pts.findIndex(p=>p[0]>x)
     pts.splice(point,0,[x,clamp((.92-y)/.84),1])
     if(n.sustain>=point)n.sustain++
     if(n.loop>=point)n.loop++
   }
 }
 drag={type:'detail',el}
 el.setPointerCapture(e.pointerId)
 detailMove(e,el)
}
function detailMove(e,el){
 const n=node(detail),[x,y]=xy(e,el)
 if(n.t==='mseg'){
   const a=n.points,p=a[point]
   if(point>0&&point<a.length-1)p[0]=clamp(x,a[point-1][0]+.006,a[point+1][0]-.006)
   p[1]=clamp((.92-y)/.84)
 }else{
   const i=Math.round(x*(n.curve.length-1)),old=drag.prev??i
   for(let j=Math.min(i,old);j<=Math.max(i,old);j++)n.curve[j]=1-2*y
   drag.prev=i
 }
 sync();paintDetail()
}
