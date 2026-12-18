import {safe} from './studio.js'
import {listen,stopPreview} from './listen.js'

const icons={
 search:'M16 16l5 5M18 10a8 8 0 1 0-16 0 8 8 0 1 0 16 0',
 star:'M12 2l3 6.6 7 .9-5.2 5.1 1.3 7.1-6.1-3.4-6.1 3.4 1.3-7.1L2 9.5l7-.9z',
 play:'M7 4l12 8-12 8Z',stop:'M5 5h14v14H5z',more:'M8 4l8 8-8 8',
 all:'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
 sound:'M3 11v3m4-7v10m5-14v18m5-13v8m4-6v4'
}
const icon=k=>`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[k]}"/></svg>`
const hues=['#89dfbf','#f5bb8e','#b2a6fc','#85cbee','#dd98c0','#cedb86']
const storage='voltaflora-stars-1'
function read(){
 try{return new Set(JSON.parse(localStorage.getItem(storage)||'[]'))}catch{return new Set()}
}
const clean=s=>s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,' ').trim()
export function browser(root,{title,items,initial='All',scope,onPick}){
 const dialog=root.closest('dialog'),stars=read()
 const sections=[...new Set(items.map(i=>i.group))]
 const key=item=>scope+'/'+(item.id??item.group+'/'+item.name)
 const fields=items.map(i=>clean([i.name,i.group,i.desc,i.tags?.join(' '),i.keywords,i.id].join(' ')))
 let category=sections.includes(initial)?initial:'All',tag='',playing=null
 root.classList.add('soundBrowser')
 root.innerHTML=`<div class="sbSearch">${icon('search')}<input type="search" autocomplete="off" aria-label="Search ${safe(title)}" placeholder="Search ${safe(title)}…" /><small></small></div><div class="sbBody"><div class="sbRail"></div><div class="sbPane"><div class="sbTags"></div><div class="sbResults"></div></div></div><div class="sbMessage" role="status"></div>`
 const $=q=>root.querySelector(q),input=$('input'),results=$('.sbResults'),rail=$('.sbRail'),filters=$('.sbTags'),message=$('.sbMessage')
 function error(e){message.textContent=e.message||String(e)}
 const categories=['All','Favorites',...sections]
 function show(keep=false){
   const terms=clean(input.value).split(' ')
   const match=items.map((_,i)=>i).filter(i=>terms.every(term=>fields[i].includes(term)))
   const inGroup=(i,g)=>g==='All'||(g==='Favorites'?stars.has(key(items[i])):items[i].group===g)
   const group=match.filter(i=>inGroup(i,category))
   const allTags=group.flatMap(i=>items[i].tags||[])
   const tags=[...new Set(allTags)].filter(t=>category!=='All'||allTags.length<24||allTags.indexOf(t)!==allTags.lastIndexOf(t))
   if(!tags.includes(tag))tag=''
   const visible=group.filter(i=>!tag||items[i].tags?.includes(tag))
   $('.sbSearch small').textContent=visible.length+' / '+items.length
   rail.innerHTML=categories.map((g,j)=>`<button data-section="${j}" aria-pressed="${category===g}" style="--ink:${hues[(j+4)%6]}">${j<2?icon(j?'star':'all'):'<i></i>'}<span>${safe(g)}</span><small>${match.filter(i=>inGroup(i,g)).length}</small></button>`).join('')
   filters.innerHTML=tags.length>1?tags.map(t=>`<button data-tag="${safe(t)}" aria-pressed="${t===tag}">${safe(t)}</button>`).join(''):''
   const top=results.scrollTop
   results.innerHTML=sections.map(g=>{
     const ids=visible.filter(i=>items[i].group===g)
     if(!ids.length)return ''
     return `<h3>${safe(g)}<small>${ids.length}</small></h3>`+ids.map(i=>{
       const a=items[i],name=safe(a.name),color=a.color||hues[sections.indexOf(g)%6]
       return `<div class="sbEntry" style="--ink:${color}">
        ${a.preview?'<button class="sbPlay" data-play="'+i+'" aria-label="Preview '+name+'">'+icon('play')+'</button>':''}
        <button class="sbPick" data-pick="${i}" ${a.action?'data-do="'+safe(a.action)+'"':''} aria-label="${name}">
         <span><b>${name}</b>${a.meta?'<small>'+safe(a.meta)+'</small>':''}</span><span class="sbDesc">${safe(a.desc||'')}</span>
        </button>
        <button data-star="${i}" aria-pressed="${stars.has(key(a))}" aria-label="Favorite ${name}">${icon('star')}</button></div>`
     }).join('')
   }).join('')||`<div class="sbEmpty">${icon('sound')}${category==='Favorites'&&!stars.size?'Star an item to keep it here.':!items.length?'Nothing saved here yet.':'No matches. Try another category or search.'}</div>`
   results.scrollTop=keep?top:0
 }
 function stop(){
   stopPreview()
   if(playing){playing.innerHTML=icon('play');playing.classList.remove('listening');playing=null}
   message.textContent=''
 }
 dialog?.addEventListener('close',stop,{once:true})
 root.onclick=async e=>{
   const b=e.target.closest('button')
   if(!b)return
   const d=b.dataset
   if(!d.do)e.stopPropagation()
   const prior=playing;stop()
   try{
     if(d.section!=null){category=categories[d.section];tag='';show();return}
     if(d.tag){tag=tag===d.tag?'':d.tag;show();return}
     if(d.star!=null){
       const k=key(items[d.star])
       if(stars.has(k))stars.delete(k);else stars.add(k)
       localStorage.setItem(storage,JSON.stringify([...stars]));show(true);return
     }
     if(d.play!=null){
       if(b===prior)return
       const item=items[d.play]
       playing=b;b.classList.add('listening');b.innerHTML=icon('stop')
       message.textContent='Preparing '+item.name+'…'
       await listen(item.preview,()=>{if(playing===b)message.textContent='Playing '+item.name},()=>{if(playing===b)stop()})
     }else if(d.pick!=null&&!d.do)onPick(items[d.pick])
   }catch(e){if(d.play==null||playing===b){stop();error(e)}}
 }
 input.oninput=e=>{e.stopPropagation();stop();category='All';tag='';show()}
 input.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();results.querySelector('[data-pick]')?.click()}}
 show();input.focus({preventScroll:true})
}
