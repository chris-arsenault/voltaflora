// Only DSP data crosses the UI/worklet boundary. Node order belongs to the editor.
function instrument(t){
 const {layers,patterns,groups,loops,locks,lockInit,label,name,gen,distribution,comparison,compareBank,padBank,sketchName,projectName,notesName,drumsName,...a}=t
 a.nodes=t.nodes.map(({bundle,bundleName,closed,names,alias,section,mini,...n})=>n).sort((a,b)=>a.id.localeCompare(b.id))
 return a
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
export class Publisher{
 send(work,g){
   const audio=JSON.parse(JSON.stringify({...instrument(g),layers:g.layers.map(instrument)}))
   const prior=this.last
   this.last=audio
   if(this.work!==work||!prior||prior.track!==audio.track||!same(prior.layers.map(t=>t.track),audio.layers.map(t=>t.track))){
     this.work=work;work.port.postMessage({g:audio});return
   }
   const changes=[]
   const old=[prior,...prior.layers]
   ;[audio,...audio.layers].forEach((t,i)=>{
     const prev=old[i]
     for(const k of new Set([...Object.keys(t),...Object.keys(prev)])){
       if(k==='layers'||same(t[k],prev[k]))continue
       if(k==='nodes'&&same(t.nodes.map(n=>[n.id,n.channels]),prev.nodes.map(n=>[n.id,n.channels]))){
         t.nodes.forEach((n,j)=>{
           const before=prev.nodes[j]
           for(const key of new Set([...Object.keys(before),...Object.keys(n)])){
             if(same(n[key],before[key]))continue
             if(key==='p'){
               for(const p in n.p)if(n.p[p]!==before.p[p])changes.push([i,'control',n.id,p,n.p[p]])
             }else changes.push([i,'node',j,key,n[key]])
           }
         })
       }else if(k==='mods'&&same(t.mods.map(noDepth),prev.mods.map(noDepth))){
         t.mods.forEach((m,j)=>{if(m.depth!==prev.mods[j].depth)changes.push([i,'depth',j,m.depth])})
       }else changes.push([i,'field',k,t[k]])
     }
   })
   if(changes.length)work.port.postMessage({changes})
 }
 knob(work,id,k,value,focus=null){
   if(!work)return
   const patch=focus===null?this.last:focus==='sum'?this.last?.kit?.bus:this.last?.kit?.pads[focus]?.patch
   const n=patch?.nodes.find(n=>n.id===id)
   if(n)n.p[k]=value
   work.port.postMessage({knob:focus===null?[id,k,value]:[id,k,value,focus]})
 }
}
function noDepth({depth,...rest}){return rest}
export function signature(t){
 return JSON.stringify([t.nodes.map(({p,curve,bypass,names,bundle,bundleName,closed,...n})=>n).sort((a,b)=>a.id.localeCompare(b.id)),t.wires,t.mods.map(noDepth),t.settings,t.chord,t.generator,t.generators,t.lanes.map(ls=>ls.filter(l=>l.on).map(l=>l.dest))])
}
export function apply(engine,changes){
 const g=engine.g
 let refresh=false
 for(const [i,op,k,v,x] of changes){
   const track=i?g.layers[i-1]:g,part=engine.parts[i]
   if(op==='control'){
     track.nodes.find(n=>n.id===k).p[v]=x
     for(const h of part.stacks)h.setKnob(k,v,x)
   }else if(op==='depth'){
     track.mods[k].depth=v;part.bound.mods[k].depth=v
   }else if(op==='node'){
     track.nodes[k][v]=x
     if(v==='curve'||v==='bypass')part.bound.nodes.find(n=>n.id===track.nodes[k].id)[v]=x
     else refresh=true
   }else{
     track[k]=v
     if(k==='volume'||['level','pan','duck','send','sendB'].includes(k))continue
     if(k==='lanes'&&part.laneKey===laneKey(track)){updateLanes(part,track);continue}
     if(k==='notes'){engine.reschedule(part);continue}
     refresh=true
   }
 }
 if(refresh)engine.set(g)
}
export const laneKey=t=>JSON.stringify(t.lanes.map(ls=>ls.filter(l=>l.on).map(l=>l.dest)))
export function updateLanes(p,t){
 for(let i=0;i<2;i++)for(const l of p.bound.lanes[i])if(l.on){
   const next=t.lanes[i].find(a=>a.on&&a.dest===l.dest)
   Object.assign(l,next,{motion:next.motion})
 }
}
