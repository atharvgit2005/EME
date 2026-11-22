/* Dependency-aware clip selection shared by the timeline and atomic operations. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.emeClipSelection=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';function fail(message,code='INVALID_CLIP_SELECTION'){throw Object.assign(new Error(message),{code});}
 function sourceEnd(project,clip){const a=project.assets?.find(a=>a.id===clip.source?.assetId);return a?.metadata?.durationTicks??a?.durationTicks??(Number.isFinite(a?.metadata?.duration)?Math.floor(a.metadata.duration*120000):null);}
 function matchingWindow(project,a,b){if(!a.source||!b.source||a.startTick!==b.startTick||(a.source.trimInTick||0)!==(b.source.trimInTick||0))return false;const video=a.type==='video'?a:b,audio=a.type==='audio'?a:b;if(video.type!=='video'||audio.type!=='audio')return false;const end=c=>c.source.trimOutTick??(c.source.trimInTick||0)+c.durationTicks;if(a.durationTicks===b.durationTicks&&end(a)===end(b))return true;const f=project.timebase.fps,frame=Math.ceil(120000*f.denominator/f.numerator);return Math.abs(a.durationTicks-b.durationTicks)<=frame&&Math.abs(end(a)-end(b))<=frame&&end(a)===sourceEnd(project,a)&&end(b)===sourceEnd(project,b);}
 function paired(project,a,b){const video=a.type==='video'?a:b,audio=a.type==='audio'?a:b;return audio.source?.assetId===video.source?.assetId+'-audio'&&matchingWindow(project,a,b);}
 function idPaired(project,a,b){return ((a.type==='video'&&b.type==='audio'&&b.id==='audio-'+a.id)||(a.type==='audio'&&b.type==='video'&&a.id==='audio-'+b.id))&&matchingWindow(project,a,b);}

 function resolve(project,clipIds,{linked=true,groups=true,captions=true}={}){
  if(!Array.isArray(clipIds)||!clipIds.length||clipIds.length>500||clipIds.some(id=>typeof id!=='string')||new Set(clipIds).size!==clipIds.length)fail('Select 1–500 distinct clip IDs.');
  const byId=new Map(project.clips.map(c=>[c.id,c])),ids=new Set(clipIds);for(const id of ids)if(!byId.has(id))fail('Selected clip no longer exists: '+id,'CLIP_NOT_FOUND');
  let changed=true;while(changed){changed=false;const add=id=>{if(byId.has(id)&&!ids.has(id)){ids.add(id);changed=true;}};
   const audioLink=(owner,id)=>{const target=byId.get(id);if(!target)return;if(owner.type!=='video'||target.type!=='audio')fail('Explicit source audio links must connect a video to audio.','INVALID_AUDIO_LINK');const times=[owner.startTick,owner.durationTicks,target.startTick,target.durationTicks];if(times.every(Number.isFinite)&&!(owner.startTick<target.startTick+target.durationTicks&&target.startTick<owner.startTick+owner.durationTicks))fail('An explicit source-audio link points to a different timeline segment; repair the saved link before editing.','STALE_AUDIO_LINK');add(id);};
   for(const id of [...ids]){const c=byId.get(id);
    if(groups)for(const g of project.layerGroups||[])if(g.clipIds.includes(id))g.clipIds.forEach(add);
    if(captions&&c.type==='video')for(const child of project.clips)if(child.metadata?.captionSourceClipId===id)add(child.id);
    if(linked){const links=c.metadata?.linkedAudioClipIds;if(links!==undefined&&(!Array.isArray(links)||links.some(id=>typeof id!=='string')))fail('Explicit audio links must be clip IDs.','INVALID_AUDIO_LINK');for(const aid of links||[])audioLink(c,aid);for(const other of project.clips){if(Array.isArray(other.metadata?.linkedAudioClipIds)&&other.metadata.linkedAudioClipIds.includes(id)){audioLink(other,id);add(other.id);}else if(idPaired(project,c,other))add(other.id);}
     const matches=project.clips.filter(other=>other.id!==id&&paired(project,c,other));if(matches.length>1)fail('Multiple source-audio links match; disable linked editing and select the intended clips explicitly.','AMBIGUOUS_AUDIO_LINK');matches.forEach(other=>add(other.id));
    }
   }
  }
  return project.clips.filter(c=>ids.has(c.id)).map(c=>c.id);
 }
 return{resolve};
});
