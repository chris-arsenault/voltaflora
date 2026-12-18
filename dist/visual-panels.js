import {lfoValue} from './synthesis.js'
import {roots,clamp} from './values.js'
import {renderSpecial,special} from './studio.js'
import {contour} from './views.js'
import {labels} from './tone.js'

const cyan='#82d9f4',pink='#ffa6c8',mint='#92e7be',white='#f3fcf9'
export function pitchLabel(p){
 const key=Math.round(p)
 return roots[(key%12+12)%12]+(Math.floor(key/12)-1)
}
const pct=x=>Math.round(100*x)+'%'
const db=x=>x>1e-5?(20*Math.log10(x)).toFixed(1):'−∞'
const text=(x,right=false)=>({c,w,h},color=white,y=h-7)=>{
 c.save();c.font='11px monospace';c.textAlign=right?'right':'left'
 c.fillStyle=color;c.fillText(x,right?w-8:8,y,w-16);c.restore()
}
function at(series,x){
 return series?.length?series[Math.round(x*(series.length-1))]:0
}
export function formatSignal(s){
 const v=s?.value??0
 switch(s?.type){
 case 'pitch':return pitchLabel(v)+'   '+(+v.toFixed(2))
 case 'hz':return (+v.toFixed(2))+' Hz'
 case 'event':return s.pitch==null?'Waiting':pitchLabel(s.pitch)+' · '+pct(s.velocity)+(v?' · On':' · Off')
 case 'notes':return s.data?.length?Array.from(s.data,pitchLabel).join('  '):'No held notes'
 case 'integer':return String(v)
 case 'velocity':return pct(v)
 case 'gate':return v?'High':'Low'
 case 'trigger':return (s.count||0)+(s.count===1?' pulse':' pulses')
 case 'audio':return db(s.peak)+' dBFS'
 case 'stereo':return 'L '+db(s.peak)+'   R '+db(s.peakR)+' dBFS'
 case 'spectrum':{
   const max=Math.max(0,...s.data||[])
   return max>1e-6?Math.round((s.data.indexOf(max)+1)*s.binHz)+' Hz · '+max.toFixed(3):'Silent'
 }
 case 'buffer':return '256 samples'
 case 'excitation':return v+' lanes'
 default:return s?v.toFixed(3):'—'
 }
}
function bars(chart,data,col,top=.09,floor=.74){
 const {c,w,h}=chart
 if(!data?.length)return
 const width=(w-14)/data.length
 c.fillStyle=col
 data.forEach((v,i)=>{
   const height=Math.max(1,h*(floor-top)*clamp(v))
   c.fillRect(7+i*width,h*floor-height,Math.max(1,width-2),height)
 })
}
function audioTrace({line},s,col,y=.46,depth=.37){
 line(x=>y-clamp(at(s?.history,x),-1,1)*depth,col,1.35)
}
function extent(history,v){
 let lo=v,hi=v
 if(history)for(const x of history){lo=Math.min(lo,x);hi=Math.max(hi,x)}
 return [lo,hi]
}
// The same typed primitives are used on rack cards and in Scope.
export function plotSignal(chart,s,col=mint,caption=true){
 const {w,h,c,line}=chart
 const history=s?.history
 if(!s){line(()=>.46,col+'50',1);return}
 switch(s.type){
 case 'audio':audioTrace(chart,s,col);break
 case 'stereo':
   audioTrace(chart,s,cyan,.25,.19)
   audioTrace(chart,{history:s.right},pink,.65,.19)
   break
 case 'buffer':audioTrace(chart,{history:s.data},col);break
 case 'spectrum':
   bars(chart,s.data?.map(v=>clamp(1+20*Math.log10(Math.max(1e-6,v))/72)),col)
   break
 case 'excitation':bars(chart,s.data,col);break
 case 'notes':
   for(const k of s.data||[]){c.fillStyle=col;c.fillRect(w*clamp(k/127)-1.5,h*.16,3,h*.54)}
   break
 case 'trigger':case 'gate':case 'event':
   line(x=>at(history,x)>.5?.21:.68,col,1.65,true)
   if(s.flash)chart.dot(w-10,10,3.5,white)
   break
 case 'pitch':case 'hz':case 'integer':{
   const [low,high]=extent(history,s.value)
   const pad=s.type==='hz'?Math.max(1,high*.1):2
   line(x=>.76-.62*(at(history,x)-low+pad)/(high-low+pad*2),col,1.7,true)
   break
 }
 default:{
   const [low,high]=extent(history,s.value),range=Math.max(1,Math.abs(low),Math.abs(high))
   line(x=>.44-.34*at(history,x)/range,col,1.7)
   if(range>1)text('±'+range.toFixed(1),true)(chart,col)
 }
 }
 if(caption)text(formatSignal(s))(chart,col)
}
function marker(chart,x,y,lead=true){
 const {w,h,c,dot}=chart,X=clamp(x*w,3,w-3),Y=clamp(y*h,3,h-3)
 if(lead){c.fillStyle='#d9f8ff40';c.fillRect(X,1,1,h-2)}
 dot(X,Y,lead?6:4,lead?'#f4fffa49':'#aae9ff2a')
 dot(X,Y,lead?3:2.3,lead?white:cyan)
}
function envelope(chart){
 const {line,p,col,n,live}=chart,voices=live?.voices||[],v=voices[0]
 const weight=t=>Math.sqrt(t)+3,sum=weight(p.Attack)+weight(p.Decay)+weight(p.Release)
 const a=.74*weight(p.Attack)/sum,b=a+.74*weight(p.Decay)/sum,r=b+.26
 const gain=v?.gain??p.Gain,from=v?.from??0
 const curve=x=>Math.pow(clamp(x),n.contour||1)*gain
 const y=x=>.78-.68*clamp(x)
 const tail=v?.stage==='Release'?v.release:p.Sustain
 line(x=>y(curve(x<a?from+(1-from)*x/a:x<b?p.Sustain+(1-p.Sustain)*Math.exp(-5*(x-a)/(b-a)):
   x<r?p.Sustain:tail*Math.exp(-5*(x-r)/(1-r)))),col,1.75,true)
 for(let i=voices.length-1;i>=0;i--){
   const pt=voices[i],t=pt.progress
   const x=pt.stage==='Attack'?a*t:pt.stage==='Decay'?a+(b-a)*t:pt.stage==='Sustain'?(b+r)/2:r+t*(1-r)
   marker(chart,x,y(pt.level),!i)
 }
 if(v){
   text(v.stage+(live.lane==null?'':' · V'+(v.lane+1)))(chart,col)
   text(pct(v.level),true)(chart)
 }else text('ADSR')(chart,col)
}
function drawEditor(chart,selected,large){
 const {n,p,live,col,phases,line}=chart
 if(n.t==='complex'&&live){
   audioTrace(chart,live.ports.Mod,'#f7997575')
   audioTrace(chart,live.ports.Out,col)
   return
 }
 renderSpecial({...n,p:n.t==='macro'?p:n.p},chart,phases,selected,large)
 if(n.t==='lfo'&&live){
   if(p.Depth!==1)line(x=>.5-.41*p.Depth*lfoValue(n,(x+(n.phase||0))%1),col+'85',1)
   marker(chart,live.phase,.5-.41*live.level)
 }
 if(n.t==='mseg'&&live?.voices.length){
   const voices=live.voices
   for(let i=voices.length-1;i>=0;i--)marker(chart,voices[i].progress,.92-.84*voices[i].level,!i)
   text(voices[0].stage,true)(chart,col,14)
 }
}
function reducer(chart){
 const {live,w,h,c,col,dot}=chart,s=live?.ports.Out,lanes=live?.lanes||0
 if(!live){text(chart.n.t==='voiceselect'?'Select voice':'Voice lanes')(chart,col);return}
 if(['audio','stereo','excitation'].includes(s.type))plotSignal(chart,s,col,false)
 else{
   const width=(w-16)/Math.max(1,lanes)
   for(let j=0;j<lanes;j++){
     const x=8+(j+.5)*width
     c.strokeStyle=live.held[j]?col:col+'46';c.lineWidth=1
     c.beginPath();c.moveTo(x,h*.28);c.bezierCurveTo(x,h*.57,w/2,h*.42,w/2,h*.63);c.stroke()
     dot(x,h*.25,Math.min(3,width*.4),s.selected===j?white:live.held[j]?col:col+'55')
   }
 }
 text((s.selected>=0?'V'+(s.selected+1)+' · ':'')+formatSignal(s))(chart,col)
 if(!['stereo','notes','excitation'].includes(s.type))text(lanes+' lanes',true)(chart,'#c3ccc9',14)
}
function euclidean(chart){
 const {p,c,w,h,dot,col,phase,live}=chart,hits=Math.min(p.Steps,p.Hits)
 for(let i=0;i<p.Steps;i++){
   const a=i*Math.PI*2/p.Steps,r=Math.min(h*.36,w*.22),x=w*.25+Math.sin(a)*r,y=h/2-Math.cos(a)*r
   const on=(i+p.Shift)*hits%p.Steps<hits
   if(live&&Math.floor(phase*p.Steps)===i)dot(x,y,5.2,white)
   dot(x,y,3,on?col:'#46524d')
 }
 c.fillStyle=col;c.font='bold 18px monospace';c.fillText(hits+' / '+p.Steps,w*.54,h*.55,w*.44)
 c.font='10px monospace';c.fillText('PULSES',w*.54,h*.76)
}
function delay(chart){
 const {p,c,w,h,col,live}=chart,ms=live?.ms??p.Time
 const span=Math.max(1000,Math.ceil(3*ms/500)*500)
 for(let j=1;j*ms<=span&&j<=28;j++){
   const height=p.Mix*.6*h*p.Feedback**(j-1)
   c.fillStyle=col;c.fillRect(8+(w-16)*j*ms/span,h*.74-height,2.5,height)
 }
 text(labels.echoMode[p.Type]+' · '+Math.round(ms)+' ms')(chart,col)
 text(span/1000+' s',true)(chart,'#a9bac4')
}
export function drawPanel(chart,selected=-1,large=false){
 const {n,d,col,p,live,line,c,w,h,dot,signals,trace}=chart
 if(special.includes(n.t))return drawEditor(chart,selected,large)
 if(n.t==='additive'){
   for(let i=0;i<64;i++){
     c.fillStyle=i<p.Partials?col:'#475556'
     c.fillRect(i*w/64,h,Math.max(1,w/64-1),-Math.max(1,n.spectrum[i]*h))
   }
   return
 }
 if(n.t==='vector'){
   for(const [i,k] of ['NW','NE','SW','SE'].entries()){
     c.fillStyle=col;c.fillText(['SIN','TRI','SAW','PLS'][p[k]],i%2?w-30:6,i<2?13:h-6)
   }
   dot((live?.x??p.X)*w,(1-(live?.y??p.Y))*h,5,col);return
 }
 if(d.render)return d.render(chart)
 const ports=live?.ports||{},[s,r]=Object.values(ports)
 switch(d.display.kind){
 case 'envelope':return envelope(chart)
 case 'delay':return delay(chart)
 case 'oscillator':
   if(s)return audioTrace(chart,s,col)
   line(x=>.5-.33*(p.Wave===0?Math.sin(x*2*Math.PI):p.Wave===1?2*x-1:p.Wave===2?(x<.5?1:-1):1-4*Math.abs(x-.5)),col,1.8)
   break
 case 'fold':
   line(x=>{const a=2*x-1;return .5-.38*(a*(1-p.Mix)+p.Mix*(1-Math.abs(((a*p.Drive+1)%4+4)%4-2)))},col,1.75)
   break
 case 'scan':return contour(chart,p,signals[n.id+'.Xpos'],signals[n.id+'.Ypos'],live)
 case 'scope':line(x=>.5-.43*clamp(trace?trace.trace[(trace.a+Math.floor(x*511))%512]:0,-1,1),col);break
 case 'rhythm':return euclidean(chart)
 case 'xy':{
   const xs=s?.history,ys=r?.history
   if(!xs?.length){text('X / Y')(chart,col);break}
   for(let i=1;i<xs.length;i++){
     c.globalAlpha=i/xs.length;c.strokeStyle=col;c.beginPath()
     c.moveTo(w*(.5+.44*xs[i-1]),h*(.5-.44*ys[i-1]))
     c.lineTo(w*(.5+.44*xs[i]),h*(.5-.44*ys[i]));c.stroke()
   }
   c.globalAlpha=1;dot(w*(.5+.44*s.value),h*(.5-.44*r.value),2.8,white);break
 }
 case 'wave':
   if(n.t==='split'){
     audioTrace(chart,s,cyan,.26,.18);audioTrace(chart,r,pink,.69,.18)
     if(s)text('L '+db(s.peak)+'   R '+db(r.peak))(chart)
   }else plotSignal(chart,s,col)
   break
 case 'percussion':
   line(x=>.47-.39*at(s?.history,x),col,1.35,true)
   line(x=>.47+.39*at(s?.history,x),col,1.35)
   break
 case 'pitch':
   plotSignal(chart,s,col)
   if(n.t==='clip'&&r){
     const vel=ports.Velocity.history
     line(x=>at(r.history,x)>.5?.34-.25*at(vel,x):.34,cyan+'90',1.1)
     text((r.value?'Gate · ':'Off · ')+pct(ports.Velocity.value),true)(chart,cyan,14)
   }else if(r)text(r.value+' held',true)(chart,cyan,14)
   break
 case 'edge':
   for(const [i,key] of d.display.ports.entries()){
     const signal=ports[key],y=(i+.5)/d.display.ports.length
     dot(Math.max(12,w-15),y*h,3,signal?.flash||signal?.value?white:col+'55')
     text(key+'  '+(signal?formatSignal(signal):'—'))(chart,col,y*h+4)
   }
   break
 case 'event':
   plotSignal(chart,s,col,false)
   if(s){
     text(r?s.count?pitchLabel(r.value)+' · '+pct(ports.Vel.value)+(s.value?' · On':' · Off'):'Waiting':formatSignal(s))(chart,col)
     if(s.count)text('×'+s.count,true)(chart,cyan,15)
   }
   break
 case 'selector':
   plotSignal(chart,s,col);text(chart.clip?'CLIP':'GEN',true)(chart,col,14);break
 case 'clock':
   if(r){c.fillStyle=col;c.fillRect(8,h*.42,(w-16)*clamp(r.value),5)}
   text('BAR  '+(r?pct(r.value):'—'))(chart,col)
   dot(w-12,12,4,s?.flash?white:col+'55')
   break
 case 'reducer':return reducer(chart)
 case 'level':case 'frame':case 'bins':return plotSignal(chart,s,col)
 case 'spread':{
   if(!live){text('Voice offsets')(chart,col);break}
   const values=live.values,span=Math.max(1,...values.map(Math.abs)),step=(w-12)/values.length
   for(const [i,v] of values.entries()){
     const x=6+step*(i+.5),y=h*(.4-.32*v/span)
     c.fillStyle=col+'60';c.fillRect(x-1,h*.4,2,y-h*.4)
     dot(x,y,Math.min(3,step*.42),col)
   }
   text(Math.min(...values).toFixed(2)+' … '+Math.max(...values).toFixed(2))(chart,col)
   break
 }
 case 'terminal':plotSignal(chart,s,col);break
 }
}
