/** Atomic linked splitting. Caption phrases are indivisible without fresh alignment. */
const Selection=require('./clip-selection'),Guards=require('./mutation-guards');
function fail(message,code='INVALID_CLIP_SPLIT'){throw Object.assign(new Error(message),{code});}
function explicitPartners(project,id){const clip=project.clips.find(c=>c.id===id),links=clip?.metadata?.linkedAudioClipIds;
 if(links!==undefined&&(!Array.isArray(links)||links.some(id=>typeof id!=='string')||new Set(links).size!==links.length))fail('Audio links must be distinct clip IDs.','INVALID_AUDIO_LINK');
 const ids=new Set(links||[]);for(const c of project.clips)if(c.metadata?.linkedAudioClipIds?.includes(id))ids.add(c.id);
 for(const id of ids)if(!project.clips.some(c=>c.id===id))fail('An explicit audio link is stale; repair it before splitting.','STALE_AUDIO_LINK');return [...ids];
}
function captionUpdates(project,clip,at){
 if(clip.metadata?.captionSourceClipId)fail('A source-caption phrase cannot be divided without verified word alignment. Replan the cue first.','CAPTION_SPLIT_REQUIRES_REPLAN');
 if(clip.type!=='video')return[];
 const updates=[];for(const c of project.clips.filter(c=>c.metadata?.captionSourceClipId===clip.id)){
  const end=c.startTick+c.durationTicks;if(c.startTick<clip.startTick||end>clip.startTick+clip.durationTicks)fail('A bound caption extends beyond its source clip; replan captions before splitting.','CAPTION_SOURCE_OUT_OF_BOUNDS');
  if(c.startTick<at&&end>at)fail('The split crosses a caption phrase. Move the cut to a cue boundary or replan from verified word alignment.','CAPTION_SPLIT_REQUIRES_REPLAN');
  if(c.startTick>=at){Guards.assertClipEditable(project,c);updates.push(c.id);}
 }return updates;
}
function safeClip(project,c){Guards.assertClipEditable(project,c);if(Guards.sceneBound(c)||c.properties?.curved_typography)fail('Replan scene-bound or curved typography before splitting.','REVALIDATE_SAFE_LAYOUT_REQUIRED');if((c.effects||[]).some(e=>e.type==='transition')||project.clips.some(v=>(v.effects||[]).some(e=>e.type==='transition'&&e.parameters?.targetClipId===c.id)))fail('Remove the transition before splitting its source layers.','TRANSITION_SPLIT_REQUIRES_REPLAN');}
function targets(project,clipIds,linked=true){if(typeof linked!=='boolean')fail('linked must be boolean');return Selection.resolve(project,clipIds,{linked,groups:false,captions:false});}
function plan(project,params){
 if(params.linked!==undefined&&typeof params.linked!=='boolean')fail('linked must be boolean');
 const ids=targets(project,params.clipIds,params.linked!==false),at=params.splitTick;if(!Number.isSafeInteger(at))fail('Split time must be an integer tick');const captions=[];
 for(const id of ids){const c=project.clips.find(c=>c.id===id);safeClip(project,c);if(at<=c.startTick||at>=c.startTick+c.durationTicks)fail('The split must be inside every linked clip.','SPLIT_OUT_OF_BOUNDS');for(const partner of explicitPartners(project,id))if(!ids.includes(partner))fail('Enable linked editing and split both explicitly linked AV clips together.','LINKED_SPLIT_REQUIRED');for(const captionId of captionUpdates(project,c,at))captions.push({id:captionId,sourceId:id});}
 return{ids,captions};
}
function singlePreflight(project,clip,at){safeClip(project,clip);if(explicitPartners(project,clip.id).length)fail('Use split_clips to split explicitly linked AV clips atomically.','LINKED_SPLIT_REQUIRED');return captionUpdates(project,clip,at);}
function rebindCaptions(project,ids,newSourceId){for(const id of ids){const c=project.clips.find(c=>c.id===id);c.metadata.captionSourceClipId=newSourceId;}}
function apply(project,params,executor){
 const p=plan(project,params),map=params.idMap;if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).length!==p.ids.length||p.ids.some(id=>typeof map[id]!=='string'||!map[id].trim())||new Set(Object.values(map)).size!==p.ids.length||Object.values(map).some(id=>project.clips.some(c=>c.id===id)))fail('Provide exactly one unique unused right-hand clip ID for each linked clip.','INVALID_SPLIT_IDS');
 for(const id of p.ids)executor._opSplitClip(project,{clipId:id,splitTick:params.splitTick,newClipId:map[id]},{compound:true});
 for(const id of p.ids){const c=project.clips.find(c=>c.id===map[id]);if(c.metadata?.linkedAudioClipIds)c.metadata.linkedAudioClipIds=c.metadata.linkedAudioClipIds.map(id=>map[id]);}
 for(const caption of p.captions)rebindCaptions(project,[caption.id],map[caption.sourceId]);
 return{affectedIds:[...p.ids,...Object.values(map),...p.captions.map(c=>c.id)]};
}
module.exports={targets,plan,apply,singlePreflight,rebindCaptions};
