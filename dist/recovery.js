import {documentOf,prepare} from './documents.js'

// One browser-local working copy, independent of named saves.
export const scratchKey='voltaflora-scratch-1'
export function recovery(current,warn,storage=()=>localStorage){
 let timer,last,blocked=false,failed=false
 function read(){
   try{
     const data=storage().getItem(scratchKey)
     if(!data)return
     const doc=JSON.parse(data)
     if(doc.kind!=='project')throw Error('Invalid scratch')
     return prepare(current().g,doc)
   }catch{
     blocked=true
     warn('Could not restore local work. Autosave paused to protect the previous copy.')
   }
 }
 function serialize(){
   const {g,alternate,bank}=current()
   return JSON.stringify(documentOf(g,'project',undefined,alternate,bank))
 }
 function flush(){
   clearTimeout(timer)
   if(blocked)return
   try{
     const data=serialize()
     if(data===last)return
     storage().setItem(scratchKey,data)
     last=data;failed=false
   }catch{
     if(!failed)warn('Local autosave failed. Export the project from Files to keep your changes.')
     failed=true
   }
 }
 function schedule(){
   clearTimeout(timer)
   timer=setTimeout(flush,500)
 }
 return {read,flush,schedule,baseline(){last=serialize()}}
}
