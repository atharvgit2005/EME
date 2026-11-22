/* One clip-local linear gain-envelope contract for browser audition and native PCM. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.emeAudioEnvelope=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';const TICKS=120000;
 function fail(message){throw Object.assign(Error('INVALID_AUDIO_ENVELOPE: '+message),{code:'INVALID_AUDIO_ENVELOPE'});}
 function validate(points,durationTicks=Infinity){
  if(!Array.isArray(points))fail('keyframes must be an array');
  if(durationTicks!==Infinity&&(!Number.isSafeInteger(durationTicks)||durationTicks<=0))fail('positive integer duration required');
  let previous=-1;for(const p of points){if(!p||Object.keys(p).some(k=>!['offsetTick','volume'].includes(k))||!Number.isSafeInteger(p.offsetTick)||p.offsetTick<0||p.offsetTick>durationTicks||p.offsetTick<=previous||typeof p.volume!=='number'||!Number.isFinite(p.volume)||p.volume<0||p.volume>2)fail('ordered unique integer clip-local times and finite gain 0–2 required');previous=p.offsetTick;}
  return points;
 }
 function evaluate(points,tick){
  if(!points?.length)return 1;if(!Number.isFinite(tick))fail('finite sample time required');
  if(tick<=points[0].offsetTick)return points[0].volume;
  for(let i=1;i<points.length;i++){const a=points[i-1],b=points[i];if(tick<b.offsetTick)return a.volume+(b.volume-a.volume)*(tick-a.offsetTick)/(b.offsetTick-a.offsetTick);}
  return points.at(-1).volume;
 }
 function slice(points,offsetTick,durationTicks){
  validate(points);if(!Number.isSafeInteger(offsetTick)||!Number.isSafeInteger(durationTicks)||durationTicks<=0)fail('integer slice interval required');if(!points.length)return[];
  return[{offsetTick:0,volume:evaluate(points,offsetTick)},...points.filter(p=>p.offsetTick>offsetTick&&p.offsetTick<offsetTick+durationTicks).map(p=>({offsetTick:p.offsetTick-offsetTick,volume:p.volume})),{offsetTick:durationTicks,volume:evaluate(points,offsetTick+durationTicks)}];
 }
 function fades(durationTicks,fadeInTicks,fadeOutTicks){
  if(![durationTicks,fadeInTicks,fadeOutTicks].every(Number.isSafeInteger)||durationTicks<=0||fadeInTicks<0||fadeOutTicks<0||fadeInTicks+fadeOutTicks>durationTicks)fail('fade lengths must fit inside the clip');
  if(!fadeInTicks&&!fadeOutTicks)return[];const points=new Map();points.set(0,fadeInTicks?0:1);if(fadeInTicks)points.set(fadeInTicks,1);if(fadeOutTicks)points.set(durationTicks-fadeOutTicks,1);points.set(durationTicks,fadeOutTicks?0:1);
  return[...points].sort((a,b)=>a[0]-b[0]).map(([offsetTick,volume])=>({offsetTick,volume}));
 }
 function applyFades(points,durationTicks,fadeInTicks,fadeOutTicks){
  validate(points,durationTicks);const edge=fades(durationTicks,fadeInTicks,fadeOutTicks);if(!edge.length)return points.map(p=>({...p}));
  const boundaries=[...new Set([0,durationTicks,...points.map(p=>p.offsetTick),...edge.map(p=>p.offsetTick)])].sort((a,b)=>a-b),value=t=>evaluate(points,t)*evaluate(edge,t),out=[{offsetTick:0,volume:value(0)}];
  // The product of two linear gains is quadratic. Preserve it as a bounded
  // linear approximation in the existing schema; no hidden fade representation.
  function segment(a,b){const va=value(a),vb=value(b),mid=(a+b)/2;if(b-a>1&&Math.abs(value(mid)-(va+vb)/2)>0.00005){const split=Math.floor(mid);segment(a,split);segment(split,b);}else out.push({offsetTick:b,volume:vb});}
  for(let i=1;i<boundaries.length;i++)segment(boundaries[i-1],boundaries[i]);return out;
 }
 function samplePoints(points,sampleRate){validate(points);if(!Number.isFinite(sampleRate)||sampleRate<=0)fail('positive sample rate required');return points.map(p=>({sample:Math.round(p.offsetTick*sampleRate/TICKS),volume:p.volume}));}
 function sampleGain(points,sample,sampleRate=48000){const keys=samplePoints(points,sampleRate);if(!keys.length)return 1;let index=0;while(index<keys.length-1&&keys[index+1].sample<=sample)index++;const a=keys[index],b=keys[index+1];return sample<a.sample||!b||a.sample>=b.sample?a.volume:a.volume+(b.volume-a.volume)*(sample-a.sample)/(b.sample-a.sample);}
 function sampleCurve(points,totalSamples,sampleRate=48000){
  if(!Number.isSafeInteger(totalSamples)||totalSamples<0)fail('nonnegative sample count required');const keys=samplePoints(points,sampleRate),curve=new Float32Array(totalSamples);if(!keys.length){curve.fill(1);return curve;}
  let index=0;for(let s=0;s<totalSamples;s++){while(index<keys.length-1&&keys[index+1].sample<=s)index++;const a=keys[index],b=keys[index+1];curve[s]=s<a.sample||!b||a.sample>=b.sample?a.volume:a.volume+(b.volume-a.volume)*(s-a.sample)/(b.sample-a.sample);}return curve;
 }
 function gainAt(audio,offsetTick,sampleRate=48000){const gain=audio?.volume??1;if(!Number.isFinite(gain)||gain<0||gain>2)fail('base gain must be 0–2');return gain*sampleGain(audio?.volumeEnvelope||[],Math.round(offsetTick*sampleRate/TICKS),sampleRate);}
 // Schedule the same linear segments used by native samples. Caller cancels
 // and reschedules on seek/edit; gain > 1 is intentional and never clamped.
 function schedule(param,audio,offsetTick,contextTime,sampleRate=48000,durationTicks=Infinity){
  const points=audio?.volumeEnvelope||[];validate(points,durationTicks);const base=audio?.volume??1;if(!Number.isFinite(base)||base<0||base>2)fail('base gain must be 0–2');
  const sample=Math.round(offsetTick*sampleRate/TICKS),now=contextTime;param.cancelScheduledValues(now);param.setValueAtTime(base*sampleGain(points,sample,sampleRate),now);
  let previousSample=sample;for(const p of samplePoints(points,sampleRate)){if(p.sample>sample){const at=now+(p.sample-sample)/sampleRate;if(p.sample===previousSample)param.setValueAtTime(base*p.volume,at);else param.linearRampToValueAtTime(base*p.volume,at);previousSample=p.sample;}}
 }
 return{TICKS,validate,evaluate,slice,fades,applyFades,samplePoints,sampleGain,sampleCurve,gainAt,schedule};
});
