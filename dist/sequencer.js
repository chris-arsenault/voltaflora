const options=(items,selected)=>items.map(([v,label])=>'<option value="'+v+'" '+(selected===v?'selected':'')+'>'+label+'</option>').join('')
export function meterControls(g){
 const [n,d]=g.meter
 const numbers=a=>a.map(v=>[v,v])
 return '<div class="signature" title="Time signature · BPM counts quarter notes"><select id="beats" aria-label="Beats per bar">'+options(numbers(Array.from({length:16},(_,i)=>i+1)),n)+'</select>/<select id="unit" aria-label="Beat unit">'+options(numbers([2,4,8,16]),d)+'</select></div>'
}
