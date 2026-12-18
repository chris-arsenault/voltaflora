import {feels,defaultFeel,groove} from './groove.js'

function illustration(feel,amount){
 const step=feels[feel].step
 const clock=groove({swing:{feel,amount},meter:[4,4]})
 const n=8/step
 return '<svg viewBox="0 0 128 18" aria-hidden="true">'+Array.from({length:n},(_,i)=>{
   const x=i*step*15.8+2,y=(clock?.time(i*step)??i*step)*15.8+2
   return '<path d="M'+x+' 2v14" stroke="#53615e"/><path d="M'+y+' '+(i%2?6:2)+'V16" stroke="currentColor" stroke-width="2.5"/>'
 }).join('')+'</svg>'
}
export function swingControl(g){
 const s=g.swing||{feel:defaultFeel,amount:0}
 return `<details class="swingBox">
 <summary title="Global swing · ${s.feel}"><svg viewBox="0 0 20 20"><path d="M2 15V5m5 10V9m4 6V5m6 10V9"/></svg>Swing <output>${s.amount}%</output></summary>
 <div class="swingPop">
   <div><strong>Global swing</strong><button data-straight>Reset</button></div>
   <label>Amount <input type="range" min="0" max="100" step="1" aria-label="Swing amount" value="${s.amount}"><output>${s.amount}%</output></label>
   <div class="swingFeels">${Object.keys(feels).map(f=>'<button data-feel="'+f+'" aria-pressed="'+(s.feel===f)+'">'+f+illustration(f,100)+'</button>').join('')}</div>
   <p>Moves the offbeats in both rows. At 100%, the regular swing patterns have a triplet feel.</p>
 </div></details>`
}
export function bindSwing(g,root,checkpoint,sync){
 const box=root.querySelector('.swingBox'),slider=box.querySelector('input')
 let changing=false
 function apply(feel,amount){
   if(!changing)checkpoint()
   g.swing={feel,amount}
   slider.value=amount
   box.querySelector('summary').title='Global swing · '+feel
   box.querySelectorAll('output').forEach(el=>el.value=amount+'%')
   for(const b of box.querySelectorAll('[data-feel]'))b.setAttribute('aria-pressed',b.dataset.feel===feel)
   sync()
 }
 box.onclick=e=>{
   const btn=e.target.closest('button')
   if(!btn)return
   if(btn.dataset.feel)apply(btn.dataset.feel,g.swing?.amount||50)
   else apply(defaultFeel,0)
 }
 slider.oninput=()=>{apply(g.swing?.feel||defaultFeel,+slider.value);changing=true}
 slider.onchange=()=>{changing=false;slider.blur()}
 box.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();box.open=false}}
}
document.addEventListener('pointerdown',e=>{
 const box=document.querySelector('.swingBox[open]')
 if(box&&!box.contains(e.target))box.open=false
})
