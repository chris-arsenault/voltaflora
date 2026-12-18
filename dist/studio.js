import {shape,lfoValue,cycles,syncNames} from './synthesis.js'
import {clamp,types,actual} from './modules.js'
export const safe=x=>String(x).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;')
export const special=['mycelium','mseg','macro','complex','lfo']
export function select(label,key,current,options){
 return '<label>'+label+' <select aria-label="'+label+'" data-setting="'+key+'">'+options.map((x,i)=>{let [value,name]=Array.isArray(x)?x:[x,x];return '<option value="'+value+'" '+(current===value?'selected':'')+'>'+safe(name)+'</option>'}).join('')+'</select></label>'
}
function slide(label,key,v,min,max,step=1){
 return '<label class="fader">'+label+' <input aria-label="'+label+'" data-setting="'+key+'" type="range" value="'+v+'" min="'+min+'" max="'+max+'" step="'+step+'"><output>'+v+'</output></label>'
}
export function trackStrip(g,btn,bank){
 return '<div class="trackStrip"><small>VARIATIONS</small>'+['A','B'].map(x=>btn('bank:'+x,x,'',x===bank?'active':'')).join('')+btn('cloneBank','Copy '+bank+' to '+(bank==='A'?'B':'A'),'','ghost')+btn('compare','Morph')+btn('mutate','Mutate','Modulation','')+'</div>'
}
export function settings(g,btn){
 const v=g.settings
 return '<input id="trackName" maxlength="26" aria-label="Instrument name" value="'+safe(g.label)+'"><div class="formGrid">'+select('Voices','settings.voices',v.voices,[1,2,3,4,6,8])+select('Steal','settings.steal',v.steal,['Oldest',['Quietest','Lowest velocity'],['Lowest','Lowest pitch']])+select('Articulation','settings.legato',v.legato,[[false,'Retrigger'],[true,'Legato']])+select('Idle voices','settings.sleep',!!v.sleep,[[false,'Free-running'],[true,'Sleep after release']])+select('Unison','settings.unison',v.unison,[1,2,3,4])+slide('Glide ms','settings.glide',v.glide,0,500)+slide('Detune ct','settings.detune',v.detune,0,60)+slide('Stereo width','settings.width',v.width,0,1,.01)+slide('Phase spread','settings.phase',v.phase,0,1,.01)+'</div><p>Voices follow piano roll and scratchpad notes. Unison stacks copies of each voice. Released voices are reused before held notes. Sleep pauses silent voice modules after release. Keep free-running for drones and self-playing patches. Slurs connect adjacent gates.</p><div class="row wrap">'+btn('close','Done','','primary')+'</div>'
}
export function mutation(g,amount,btn){
 return select('Distribution','distribution',g.distribution||'Uniform',['Uniform','Bell','Up','Down'])+slide('Variation %','variation',amount,1,100)+'<p>Checked controls stay fixed. Output gain and tuning start locked. Automation and cables stay intact.</p><div class="locklist">'+g.nodes.map(n=>'<div class="row wrap"><strong>'+types[n.t].name+'</strong>'+Object.keys(n.p).map(k=>'<label><input type="checkbox" data-lock="'+n.id+'.'+k+'" '+(g.locks.includes(n.id+'.'+k)?'checked':'')+'>'+k+'</label>'+['Min','Max'].map((label,i)=>'<label>'+label+' <input type="number" min="0" max="100" style="width:68px" data-limit="'+n.id+'.'+k+'" data-end="'+i+'" value="'+(g.limits?.[n.id+'.'+k]?.[i]??i*100)+'"></label>').join('')).join('')+'</div>').join('')+'</div><div class="bar">'+btn('lockall','Lock all','','ghost')+btn('unlock','Unlock all','','ghost')+btn('vary','Mutate instrument','Modulation','primary')+'</div>'
}
export function randomize(g,amount,random=Math.random){
 for(const n of g.nodes)for(const k in n.p){
   if(g.locks.includes(n.id+'.'+k))continue
   const [lo,hi]=g.limits?.[n.id+'.'+k]??[0,100]
   const delta=g.distribution==='Bell'?(random()+random()+random())*2/3-1:g.distribution==='Down'?-random():g.distribution==='Up'?random():random()*2-1
   n.p[k]=clamp(n.p[k]+delta*amount/100,lo/100,hi/100)
 }
}
export function coord(i){
 const a=2.399963*i,r=Math.sqrt((i+.75)/32)
 return [.5+.44*r*Math.cos(a),.5+.435*r*Math.sin(a)]
}
export function renderSpecial(n,plot,phases,selected=-1,large=false){
 const {w,h,c,line,dot}=plot,d=types[n.t],col=d.color
 if(n.t==='mycelium'){
   for(const [i,j] of n.edges){
     const a=coord(i),b=coord(j)
     c.beginPath();c.moveTo(w*a[0],h*a[1]);c.lineTo(w*b[0],h*b[1]);c.strokeStyle=i===n.pickup||j===n.pickup?'#ffdd8c':'#7cdb9c87';c.lineWidth=large?1.6:1;c.stroke()
   }
   for(let i=0;i<32;i++){
     const [a,b]=coord(i),v=phases?.[i]??i*.618,q=(1+Math.sin(v*6.283))*.5,r=large?11:2.6,x=a*w,y=b*h
     const color=selected===i?'#e5b3ff':n.pickup===i?'#ffdd8c':col
     dot(x,y,r*(1.5+q),color+'24');dot(x,y,r*(.8+.2*q),color)
     if(large){c.fillStyle='#112617';c.textAlign='center';c.font='bold 11px monospace';c.fillText(i+1,x,y+4)}
   }
 }else if(n.t==='mseg'){
   const a=n.points
   if(large){c.fillStyle='#70c2ff18';c.fillRect(w*a[n.loop][0],0,w*(a[n.sustain][0]-a[n.loop][0]),h)}
   line(x=>.92-.84*shape(a,x),col,2,true)
   for(let i=0;i<a.length;i++){
     dot(a[i][0]*w,(.92-.84*a[i][1])*h,large?6:2.5,i===selected?'white':i===n.sustain?'#ffda78':col)
     if(large){c.fillStyle='white';c.font='12px monospace';c.fillText(i+1,clamp(a[i][0]*w+5,3,w-22),(.92-.84*a[i][1])*h-9)}
   }
 }else if(n.t==='lfo')line(x=>.5-.41*lfoValue(n,(x+(n.phase||0))%1),col,2)
 else if(n.t==='complex'){
   // A stopped Duplex preview uses the same oscillators and feedback path.
   const p=Object.fromEntries(Object.entries(n.p).map(([k,x])=>[k,actual(d.params[k],x)]))
   const o={Out:{},Mod:{},Raw:{}},s={a:0,b:0,c:0,z:0}
   const tick=d.prepare({n,p,o,s,sr:48000,r:{FM:{v:0},Sync:{v:0},Pitch:{v:69}}})
   const count=clamp(Math.round(96000/(440*2**((n.tune||0)/12))),32,2048)
   const a=[],b=[]
   for(let i=0;i<count;i++){tick();a.push(o.Mod.v);b.push(o.Out.v)}
   line(x=>.5-.36*a[Math.round((count-1)*x)],'#f7997570')
   line(x=>.5-.38*b[Math.round((count-1)*x)],col,1.8)
 }else if(n.t==='macro'){
   for(let i=0;i<4;i++){const x=(i+.5)*w/4;c.fillStyle=col;c.fillRect(x-w*.06,h*.7*(1-n.p['ABCD'[i]]),w*.12,h*.7*n.p['ABCD'[i]]);c.textAlign='center';c.font='11px monospace';c.fillText(n.names[i],x,h-5,w/4-3)}
 }
}
export function editor(n,btn,mode,sel){
 const canvas='<canvas id="detail" class="wide '+n.t+'"></canvas>'
 const def=types[n.t]
 let ui=''
 if(n.t==='mycelium')ui='<div class="row wrap">'+['Disturb','Connect','Pickup'].map(k=>btn('network:'+k,k,'',mode===k?'active':'')).join('')+'<div class="grow"></div>'+btn('ring','Ring')+btn('reseed','Restore links')+'</div>'+canvas+'<p>'+(mode==='Connect'?'Choose two nodes to toggle their connection.':mode==='Disturb'?'Click any node during playback to shift its phase.':'Select the node whose neighborhood feeds Tap and Focus.')+' Pickup '+(n.pickup+1)+' · '+n.edges.length+' links</p>'
 if(n.t==='mycelium'){
   const ids=Array.from({length:32},(_,i)=>[i,i+1])
   const idx=n.pickup
   ui+='<div class="row wrap">'+btn('topology:star','Star')+btn('topology:mesh','Mesh')+btn('topology:clear','Clear links')+'</div><div class="formGrid">'+select('East / Inject','node.east',n.east??10,ids)+select('West','node.west',n.west??21,ids)+select('Excitation','node.distribute',!!n.distribute,[[false,'East'],[true,'East + voice index']])+slide('Link motion','node.evolve',n.evolve||0,0,1,.01)+slide('Node '+(idx+1)+' semitones','tune.'+idx,n.tuning?.[idx]||0,-24,24,.1)+n.edges.map(([a,b,w],i)=>a===idx||b===idx?slide('Weight '+(a+1)+' ↔ '+(b+1),'weight.'+i,w??1,-3,3,.01):'').join('')+'</div>'
 }
 if(n.t==='lfo')ui=canvas+'<div class="formGrid">'+select('Shape','node.mode',n.mode,['Draw','Sine','Triangle','Pulse','Bend'])+select('Clock','node.sync',n.sync,[[false,'Free Hz'],[true,'Sync']])+(n.sync?select('Cycle','node.division',n.division,syncNames.map((name,i)=>[i,name])):'')+slide('Phase','node.phase',n.phase,0,1,.01)+slide('Bend / width','node.bend',n.bend,.01,.99,.01)+'</div>'
 if(n.t==='lfo')ui+='<div class="row wrap">'+[33,129,513].map(size=>btn('resolution:'+size,size+' points','',n.curve.length===size?'active':'')).join('')+btn('smooth','Smooth')+btn('invert','Invert')+'</div>'
 if(n.t==='macro')ui='<div class="formGrid">'+n.names.map((k,i)=>'<label>'+('ABCD'[i])+' <input maxlength="16" data-macro="'+i+'" value="'+safe(k)+'"></label>').join('')+'</div>'
 if(n.t==='mseg'){
   const options=n.points.map((_,i)=>[i,'Point '+(i+1)])
   ui=canvas+'<p>Click to insert a point. Drag to move it. Select an endpoint to curve the segment leading into it.</p><div class="formGrid">'+select('Time base','node.sync',!!n.sync,[[false,'Seconds'],[true,'Musical']])+(n.sync?select('Envelope length','node.division',n.division??2,syncNames.map((name,i)=>[i,name])):'')+select('Behavior','node.behavior',n.behavior,['Sustain','Loop','One shot'])+select('Hold / end','node.sustain',n.sustain,options.slice(1,-1))+select('Loop start','node.loop',n.loop,options.slice(0,n.sustain))+(sel>0?slide('Curve '+(sel+1),'curve.value',n.points[sel][2]??1,.15,5,.05):'')+'</div>'+(sel>0&&sel<n.points.length-1?btn('dropPoint','Remove point','trash',''):'')
 }
 if(n.t==='complex'){
  const waves=['Sine','Triangle','Saw','Square']
  ui=canvas+'<div class="formGrid">'+select('Carrier','node.carrier',n.carrier||'Sine',waves)+select('Modulator','node.modWave',n.modWave||'Sine',waves)+select('Topology','node.topology',n.topology||'Through-zero',['Through-zero','Phase','Exponential'])+slide('Feedback FM','node.back',n.back||0,-3,3,.01)+slide('Tune st','node.tune',n.tune||0,-24,24,.01)+slide('Mod offset st','node.modTune',n.modTune||0,-24,24,.01)+'</div>'
 }
 return ui+'<div class="formGrid">'+Object.keys(n.p).map((k,i)=>slide(n.names?.[i]??k,'param.'+k,n.p[k],0,1,.001)).join('')+'</div>'
}
