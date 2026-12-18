// Time-domain waveguide and dissipative modal banks. Limit stored energy,
// not just the summed output, so overloads don't leave a hidden ringing tail.
import {clamp} from './values.js'
const tau=2*Math.PI,u=(x=.5)=>[0,1,x,'%'],edge=['gate','trigger'],cv=['cv']
const hit={Strike:edge,Gate:['gate'],Velocity:['velocity','cv']}
const control={Hardness:u(.6),Pressure:u(.55)}
const play={Tune:[-24,24,0,'st'],Tuning:[0,1,0,'tuning',1],Drive:[0,6,1,'×'],Decay:[.04,16,2.8,'s',0,true],Damping:u(.35)}
const defs={Pitch:48,Velocity:1}
export const labels={tuning:['Musical','Physical'],geometry:['Closed','Open','Bottle','Box'],shape2:['Round','Rectangle'],excitation:['Impulse','Pick','Hammer','Noise','Friction','Breath','Bow']}
function source({s,r,p,sr},fixed){
 s.noise??=192803;s.age??=0
 return (feedback=0)=>{
   const type=fixed??p.Type,high=r.Strike.v>0||(!r.Strike.contract&&r.Gate.v>0)
   const fresh=high&&(!s.high||r.Strike.attack||r.Gate.attack)
   if(fresh){s.age=0;s.vel=clamp(r.Velocity.v);s.impulse=1}
   s.high=high
   const pressure=clamp(p.Pressure+(r.Pressure?.v||0)),hard=clamp(p.Hardness+(r.Hardness?.v||0))
   const sustain=type>=4&&(r.Gate.v>0||high)
   if(!sustain&&!(s.impulse>.0001))return 0
   s.noise=(Math.imul(s.noise,1664525)+1013904223)>>>0
   const noise=s.noise/2147483648-1
   const rough=clamp((p.Roughness??.28)+(r.Roughness?.v||0))
   const duration=(p.Duration??(type===1?7:14))*.001
   const t=s.age++/sr
   const k=1-Math.exp(-tau*(240+hard**2*15000)/sr)
   s.lp=(s.lp||0)+k*(noise-(s.lp||0))
   const impulse=s.impulse||0
   s.impulse=sustain?1:impulse*Math.exp(-6/(duration*sr))
   let x
   switch(type){
    case 0:x=fresh?1:0;break
    case 1:x=.6*s.lp+.45*Math.sin(Math.min(Math.PI,t*Math.PI*(450+hard*1600)));break
    case 2:x=Math.sin(Math.min(Math.PI,t*Math.PI*(250+hard*1500)))+.19*s.lp;break
    case 3:x=s.lp;break
    case 4:x=.18*Math.tanh((s.lp+rough*noise)*3);break
    case 5:x=.13*(s.lp+rough*.25*noise);break
    case 6:{
      const speed=pressure*.24-feedback
      x=.15*(speed*Math.exp(-7*speed*speed)+rough*.25*s.lp);break
    }
   }
   return x*(type===0?1:impulse)*(s.vel??clamp(r.Velocity.v))*(.25+pressure)
 }
}
function body(name,description,physical,prepare,type){
 const inputs={In:['audio'],Pitch:['pitch'],...hit}
 for(const k of [...Object.keys(physical),'Damping','Hardness','Pressure','Decay'])if(!['Geometry','Shape'].includes(k))inputs[k]=cv
 return {name,description,color:'#edbb86',pitched:true,defaults:defs,inputs,outputs:{Out:'audio',Bridge:'audio',Energy:'cv'},
 params:{...play,...physical,...control,Type:[0,6,type,'excitation',1]},prepare,render:picture}
}
const read=(r,p,key)=>clamp(p[key]+r[key].v)
const hz=(r,p)=>440*2**((clamp(r.Pitch.v+p.Tune,0,127)-69)/12)
const decay=(r,p)=>clamp(p.Decay*2**(3*r.Decay.v),.025,20)
function finish(o,s,wet,bridge,sr){
 s.dc=(s.dc||0)+(wet-(s.dc||0))*38/sr
 o.Out.v=.92*Math.tanh(wet-s.dc);o.Bridge.v=.92*Math.tanh(bridge)
 s.energy=(s.energy||0)+(o.Out.v**2-(s.energy||0))*Math.min(1,150/sr)
 o.Energy.v=Math.sqrt(s.energy)
}
function string(ctx){
 const {s,p,r,o,sr}=ctx,excite=source(ctx)
 const len=Math.ceil(sr/12)+8,buf=s.line??=new Float64Array(len)
 const pluck=s.pickLine??=new Float64Array(len)
 let pos=s.pos||0,loss=0,d=0,g=0,ap=0,at=0,pick=0,bright=0,step=0
 const tap=delay=>{
   let t=pos-delay;if(t<0)t+=len
   const i=Math.floor(t),k=t-i
   return buf[i]+(buf[i+1===len?0:i+1]-buf[i])*k
 }
 return ()=>{
   if(!(step++&7)){
     const tension=.06+read(r,p,'Tension'),density=.06+read(r,p,'Density')
     const f=clamp(hz(r,p)*(p.Tuning?Math.sqrt(tension/density):1),12,sr*.22)
     const stiff=read(r,p,'Stiffness')
     bright=read(r,p,'Brightness')
     ap=.06+.53*stiff+.1*tension
     loss=clamp(.035+.54*read(r,p,'Damping')+.28*(1-bright)+.06*density,.02,.94)
     // Account for group delay of the low-pass and dispersive all-pass.
     d=Math.max(2.05,sr/f-loss-(1-ap)/(1+ap))
     g=Math.exp(-Math.log(1000)/(f*decay(r,p)))
     at=.02+.96*read(r,p,'Pluck');pick=.02+.96*read(r,p,'Pickup')
     s.period??=d
   }
   s.period+=(d-s.period)*Math.min(1,2100/sr)
   const period=s.period,back=tap(period)
   const low=back+((s.last||0)-back)*loss
   s.last=back
   const dispersed=ap*low+(s.memory||0)
   s.memory=low-ap*dispersed
   const strike=excite(back)
   pluck[pos]=strike
   const direct=strike-.8*pluck[(pos+len-Math.max(1,Math.round(period*at)))%len]
   const injection=direct+Math.tanh(r.In.v)*p.Drive*.12
   const x=dispersed*g+injection
   // Unity gain for quiet waves, a soft knee on overdriven recirculation.
   buf[pos]=Math.abs(x)<.72?x:Math.sign(x)*(.72+.28*Math.tanh((Math.abs(x)-.72)/.28))
   const out=tap(Math.max(1,period*pick))-back
   const bridge=back-tap(Math.max(1,period*at))
   finish(o,s,(out*.56+bridge*.2+back*.13)*(1+bright),bridge,sr)
   s.pos=pos=(pos+1)%len
 }
}
const circle=[1,1.593,2.136,2.296,2.653,2.918,3.156,3.5,3.599,3.652,4.06,4.23]
function modes(ctx){
 const {n,s,p,r,o,sr}=ctx,drum=n.t==='membrane',excite=source(ctx),N=12
 const x=s.mX??=new Float64Array(N),y=s.mY??=new Float64Array(N)
 const a=new Float64Array(N),b=a.slice(),inGain=a.slice(),outGain=a.slice()
 let tick=0,bridge=0,fundamental=0
 return ()=>{
   if(!(tick++&15)){
     const depth=read(r,p,'Damping'),time=decay(r,p)
     let f=hz(r,p),ratio=1,scatter=0,filter=0,aperture=1,loading=1
     if(drum){
       ratio=.5+read(r,p,'Aspect')*1.5
       const rim=read(r,p,'Rim')
       scatter=read(r,p,'Spread')*.04+rim*.008
       const mass=read(r,p,'Mass'),tension=read(r,p,'Tension')
       filter=.025+(1-rim)*.14+.1*mass
       loading=(.75+.5*tension)/(1+.42*mass)
       if(p.Tuning)f*=Math.sqrt((.08+read(r,p,'Tension'))/(.08+read(r,p,'Mass')))*(.86+.28*rim)
     }else{
       const length=.08+2*read(r,p,'Length'),diam=.015+.3*read(r,p,'Diameter')
       aperture=.025+.975*read(r,p,'Aperture')
       const volume=.0003+.08*read(r,p,'Volume')
       ratio=clamp(length/diam,1,7)
       filter=read(r,p,'Absorption')*.28+diam*.15/length
       loading=.68+Math.min(.45,diam/length)+(p.Geometry>=2?.16-volume*2:0)
       if(p.Tuning){
         const natural=[343/(4*(length+.3*diam)),343/(2*(length+.6*diam)),343/tau*Math.sqrt(Math.PI*(diam*aperture/2)**2/(volume*(length+.85*diam))),171.5/Math.cbrt(volume)][p.Geometry]
         f*=natural/130.81278265
       }
     }
     fundamental=f=clamp(f,14,sr*.43)
     const at=.025+.95*read(r,p,'Position')
     for(let i=0;i<N;i++){
       const m=i%4+1,l=1+(i>>2)
       const box=Math.sqrt((m*m+ratio*ratio*l*l)/(1+ratio*ratio))
       const mult=drum?(p.Shape?box:circle[i])*(1+scatter*i):p.Geometry===0?2*i+1:p.Geometry===1?i+1:p.Geometry===2?i?2+i*ratio:1:box
       const freq=f*mult,cut=clamp((.475-freq/sr)*20)
       const angle=tau*Math.min(.475,freq/sr)
       const radius=Math.exp(-6.908*(1+depth*i*.75+filter*i*i)/(sr*time))
       a[i]=radius*Math.cos(angle);b[i]=radius*Math.sin(angle)
       inGain[i]=loading*Math.sin(Math.PI*at*(i+1))*cut
       outGain[i]=cut/(1+.49*i)*(drum?1:i?aperture*(p.Geometry===2?.24:1):1)
     }
   }
   const noise=drum?0:(s.noise/2147483648-1)*read(r,p,'Turbulence')*.012
   const impulse=(excite(bridge)*(.025+.025*clamp(fundamental/950))+Math.tanh(r.In.v)*p.Drive*.003)*(48000/sr)
   const drive=impulse+noise*(r.Gate.v>0?1:0)
   let wet=0;bridge=0
   for(let i=0;i<N;i++){
     let u=a[i]*x[i]-b[i]*y[i]+inGain[i]*drive,v=b[i]*x[i]+a[i]*y[i]
     const power=u*u+v*v
     if(power>.36){const scale=.6/Math.sqrt(power);u*=scale;v*=scale}
     x[i]=u;y[i]=v;wet+=outGain[i]*v;bridge+=outGain[i]*u
   }
   finish(o,s,wet,bridge,sr)
 }
}
function picture({w,h,p,c,col,live,line,dot}){
 const energy=live?.energy||0
 if(p.Pluck!=null){
   line(t=>.5-.38*Math.sin(Math.PI*t)*(live?.strand?.[Math.min(63,Math.floor(t*64))]||0),col)
   for(const [v,k] of [[p.Pluck,'#ffe193'],[p.Pickup,'#81dfff']]){c.fillStyle=k;c.fillRect(v*(w-3),h*.19,3,h*.62)}
 }else{
   for(let i=0;i<12;i++){
     const v=live?.partials?.[i]||0
     c.fillStyle=col;c.globalAlpha=.45+.55*clamp(energy*3);c.fillRect(i*w/12+2,h*.84,Math.max(1,w/12-4),-h*(.025+Math.min(.73,v*1.3)))
   }
   c.globalAlpha=1;dot(w*p.Position,h*.14,3,col)
 }
}
export const bodies={
 string:body('String','Fractional-delay string with a dispersive bridge. Gold marks the pluck, blue the pickup. Physical tuning follows tension and density.',{Tension:u(),Density:u(),Stiffness:u(.24),Brightness:u(.7),Pluck:u(.22),Pickup:u(.76)},string,1),
 cavity:body('Cavity','Closed or open air column, Helmholtz bottle or box. Switch to Physical for dimensions to set the fundamental. Feed In or strike the body.',{Geometry:[0,3,0,'geometry',1],Length:u(.3),Diameter:u(.24),Volume:u(.27),Aperture:u(.55),Absorption:u(.32),Position:u(.29),Turbulence:u(.08)},modes,2),
 membrane:body('Membrane','Twelve modes of a circular or rectangular skin. Strike near the center or edge. Physical tuning follows mass, rim and tension.',{Shape:[0,1,0,'shape2',1],Aspect:u(.38),Tension:u(),Mass:u(),Rim:u(.6),Spread:u(.18),Position:u(.31)},modes,2),
 exciter:{name:'Exciter',color:'#edbb86',description:'Strike a body or sustain friction, breath or bow with Gate. Patch Out into one or more audio inputs.',inputs:{...hit,Hardness:cv,Pressure:cv,Roughness:cv,Feedback:['audio']},outputs:{Out:'audio'},params:{Type:[0,6,1,'excitation',1],...control,Duration:[1,700,20,'ms',0,true],Roughness:u(.3)},prepare(ctx){const drive=source(ctx);return ()=>{ctx.o.Out.v=drive(ctx.r.Feedback.v)}}}
}
