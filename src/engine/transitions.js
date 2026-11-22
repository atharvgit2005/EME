/* Explicit visual transitions. Shared integer-clock semantics for preview/export. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.emeTransitions=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const isDissolve=e=>e?.type==='transition'&&e.parameters?.transitionType==='cross_dissolve';
 const fail=message=>{throw Object.assign(new Error(message),{code:'INVALID_VISUAL_TRANSITION'});};
 function frameAligned(p,tick){const f=p.timebase?.fps;return Number.isSafeInteger(tick)&&tick>=0&&f?.numerator>0&&f?.denominator>0&&tick*f.numerator%(120000*f.denominator)===0;}
 function validateFades(project,clip){
  const f=clip.properties?.opacity_fades;if(f===undefined)return null;
  if(!f||typeof f!=='object'||Array.isArray(f)||Object.keys(f).some(k=>!['fadeInTicks','fadeOutTicks','domain'].includes(k))||!['fadeInTicks','fadeOutTicks'].every(k=>Object.hasOwn(f,k)))fail('Visual fades require fadeInTicks and fadeOutTicks, with an optional preserved domain');
  let duration=clip.durationTicks;
  if(f.domain!==undefined){const d=f.domain;if(!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).length!==2||!['offsetTick','durationTicks'].every(k=>Object.hasOwn(d,k))||!Number.isSafeInteger(d.offsetTick)||!Number.isSafeInteger(d.durationTicks)||d.durationTicks<=0||!Number.isSafeInteger(d.offsetTick+clip.durationTicks))fail('Preserved fade domain requires a safe integer offset and positive duration');duration=d.durationTicks;}
  if(clip.type==='audio'||![f.fadeInTicks,f.fadeOutTicks].every(t=>frameAligned(project,t))||f.fadeInTicks+f.fadeOutTicks>duration)fail('Visual fade durations must be nonnegative frame-aligned ticks and fit their original domain without overlap');
  return f;
 }
 function sliceFades(project,clip,offsetTick,durationTicks){
  const f=validateFades(project,clip);if(!f)return null;
  if(!Number.isSafeInteger(offsetTick)||!Number.isSafeInteger(durationTicks)||durationTicks<=0)fail('Fade slicing requires integer offset and positive duration');
  const domain={offsetTick:(f.domain?.offsetTick??0)+offsetTick,durationTicks:f.domain?.durationTicks??clip.durationTicks};
  if(!Number.isSafeInteger(domain.offsetTick)||!Number.isSafeInteger(domain.offsetTick+durationTicks))fail('Preserved fade clock exceeds integer range');
  return{fadeInTicks:f.fadeInTicks,fadeOutTicks:f.fadeOutTicks,...(domain.offsetTick===0&&domain.durationTicks===durationTicks?{}:{domain})};
 }
 function validateProject(project){
  if(!Array.isArray(project.clips))return [];
  const clips=project.clips,tracks=new Map((project.tracks||[]).map(t=>[t.id,t])),assets=new Map((project.assets||[]).map(a=>[a.id,a])),incoming=new Set(),dissolves=[];
  for(const c of clips)validateFades(project,c);
  for(const outgoing of clips){const effects=(outgoing.effects||[]).filter(isDissolve);if(effects.length>1)fail('A clip may have only one outgoing dissolve');
   for(const e of effects){const v=e.parameters,target=clips.find(c=>c.id===v.targetClipId);if(Object.keys(v).some(k=>!['transitionType','alignment','durationTicks','targetClipId'].includes(k))||(v.alignment!==undefined&&v.alignment!=='overlap'))fail('Cross dissolve uses an existing timeline overlap; unknown parameters are not supported');
    if(!target||target===outgoing||incoming.has(target.id))fail('Dissolve needs a distinct existing target with at most one incoming dissolve');
    const lower=tracks.get(outgoing.trackId),upper=tracks.get(target.trackId);
    if([outgoing,target].some(c=>c.type!=='video')||lower?.kind!=='visual'||upper?.kind!=='visual'||lower.muted||upper.muted||!Number.isInteger(lower.zIndex)||!Number.isInteger(upper.zIndex)||upper.zIndex<=lower.zIndex)fail('Dissolve requires two unmuted opaque video layers with incoming above outgoing');
    const end=outgoing.startTick+outgoing.durationTicks;
    if(!frameAligned(project,v.durationTicks)||v.durationTicks<=0||v.durationTicks>Math.min(outgoing.durationTicks,target.durationTicks)||target.startTick<=outgoing.startTick||target.startTick!==end-v.durationTicks||!frameAligned(project,target.startTick))fail('Dissolve duration must exactly match the existing positive overlap on output frame boundaries; move clips explicitly before adding the transition');
    if(clips.some(c=>c!==outgoing&&c!==target&&c.type!=='audio'&&!tracks.get(c.trackId)?.muted&&(tracks.get(c.trackId)?.zIndex>=lower.zIndex&&tracks.get(c.trackId)?.zIndex<=upper.zIndex)&&c.startTick<end&&c.startTick+c.durationTicks>target.startTick))fail('Another visual layer interferes with the dissolve stack');
    for(const c of [outgoing,target]){
     const t=c.transform||{};
     if((t.x||0)!==0||(t.y||0)!==0||(t.rotation||0)!==0||(t.scaleX??1)!==1||(t.scaleY??1)!==1||(t.opacity??1)!==1||(t.anchorX??.5)!==.5||(t.anchorY??.5)!==.5||c.properties?.layer_mask||(c.properties?.opacity_fades&&(c.properties.opacity_fades.fadeInTicks||c.properties.opacity_fades.fadeOutTicks))||(project.layerGroups||[]).some(g=>g.clipIds.includes(c.id))||(project.animations||[]).some(a=>a.clipId===c.id)||(c.effects||[]).some(effect=>!isDissolve(effect)&&!['brightness','contrast','invert'].includes(effect.type)))fail('Dissolve clips must cover the full frame, without masks, groups, fades or competing animation');
     const a=assets.get(c.source?.assetId),start=c.source?.trimInTick??0,stop=c.source?.trimOutTick??start+c.durationTicks,available=a?.metadata?.durationTicks??a?.durationTicks??(Number.isFinite(a?.metadata?.duration)?Math.floor(a.metadata.duration*120000):null);
     if(!a||a.type!=='video'||a.metadata?.hasAlpha===true||!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(stop)||stop-start!==c.durationTicks||!Number.isSafeInteger(available)||available<stop)fail('Dissolve requires a verified opaque source range covering each complete clip; source handles are never invented');
    }
    incoming.add(target.id);dissolves.push({outgoingId:outgoing.id,incomingId:target.id,startTick:target.startTick,endTick:end,durationTicks:v.durationTicks});
   }
  }
  for(const d of dissolves){const next=dissolves.find(x=>x.outgoingId===d.incomingId);if(next&&next.startTick<d.endTick)fail('Chained dissolve windows must not overlap');}
  return dissolves;
 }
 function opacityAt(project,clip,absoluteTick){
  const f=clip.properties?.opacity_fades,local=absoluteTick-clip.startTick,fadeLocal=local+(f?.domain?.offsetTick??0),fadeDuration=f?.domain?.durationTicks??clip.durationTicks;let alpha=1;
  if(f?.fadeInTicks)alpha*=Math.max(0,Math.min(1,fadeLocal/f.fadeInTicks));
  if(f?.fadeOutTicks)alpha*=Math.max(0,Math.min(1,(fadeDuration-fadeLocal)/f.fadeOutTicks));
  for(const from of project.clips||[]){const e=(from.effects||[]).find(e=>isDissolve(e)&&e.parameters.targetClipId===clip.id);if(e)alpha*=Math.max(0,Math.min(1,local/e.parameters.durationTicks));}
  return alpha;
 }
 function alphaExpression(project,clip,clock){
  const parts=[],f=clip.properties?.opacity_fades,fadeClock=f?.domain?`((${clock})+(${f.domain.offsetTick}))`:clock,fadeDuration=f?.domain?.durationTicks??clip.durationTicks;
  if(f?.fadeInTicks)parts.push(`clip((${fadeClock})/${f.fadeInTicks},0,1)`);
  if(f?.fadeOutTicks)parts.push(`clip((${fadeDuration}-(${fadeClock}))/${f.fadeOutTicks},0,1)`);
  for(const from of project.clips||[]){const e=(from.effects||[]).find(e=>isDissolve(e)&&e.parameters.targetClipId===clip.id);if(e)parts.push(`clip((${clock})/${e.parameters.durationTicks},0,1)`);}
  return parts.length?parts.join('*'):null;
 }
 return{isDissolve,frameAligned,validateFades,sliceFades,validateProject,opacityAt,alphaExpression};
});
