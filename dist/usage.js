// Elapsed worklet time, averaged over audio frames. The audio clock itself
// advances by a fixed quantum and cannot measure time spent rendering.
const now=globalThis.performance?.now?.bind(globalThis.performance)??globalThis.Date?.now
export class RenderLoad{
 constructor(clock=now){this.clock=clock}
 elapsed=0
 frames=0
 value=null
 begin(){this.start=this.clock?.()}
 end(frames,sr){
   if(this.start==null)return
   this.elapsed+=Math.max(0,this.clock()-this.start)
   this.frames+=frames
   if(this.frames>=sr*.65){
     this.value=this.elapsed*sr/(10*this.frames)
     this.frames=this.elapsed=0
   }
 }
}
export function usageMeters(help){
 const meter=(id,label,title,body)=>`<span class="usage" tabindex="0" ${help({title,body})}><span>${label}</span><i></i><output id="${id}">—</output></span>`
 return '<div class="usageGroup">'+meter('cpuLoad','CPU','Audio render load','Time spent in the synth’s audio processor as a percentage of the time available to render each block. Averaged over 650 ms. At 100% playback can break up.')+meter('memLoad','MEM','JavaScript heap','Approximate heap in use against the browser’s heap limit. Excludes some audio buffers. A dash means this browser does not report it.')+'</div>'
}
export function showUsage(load){
 const heap=globalThis.performance?.memory
 function write(id,text,fraction){
   const o=document.getElementById(id)
   if(!o)return
   o.textContent=text
   o.parentNode.style.setProperty('--usage',Math.min(100,100*fraction)+'%')
   o.parentNode.style.setProperty('--ink',fraction>=.95?'#ff917e':fraction>=.75?'#f3c47f':'#8ce4b4')
 }
 write('cpuLoad',load==null?'—':Math.round(load)+'%',(load||0)/100)
 write('memLoad',heap?Math.round(heap.usedJSHeapSize/1048576)+' MB':'—',heap?heap.usedJSHeapSize/heap.jsHeapSizeLimit:0)
}
