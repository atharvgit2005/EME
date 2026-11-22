/** Batch changes mutate a cloned candidate; OperationExecutor validates/commits once. */
const Selection=require('./clip-selection'),Guards=require('./mutation-guards'),{MediaTime}=require('./time');
function fail(message,code='INVALID_CLIP_BATCH'){throw Object.assign(new Error(message),{code});}
function kind(clip,track){if(!track)fail('Destination track missing','TRACK_NOT_FOUND');if((clip.type==='audio')!==(track.kind==='audio'))fail('Choose a compatible destination track: audio and visual clips require matching kinds','TRACK_TYPE_MISMATCH');if(track.locked)fail('Destination track is locked','TRACK_LOCKED');}
function apply(project,type,params){
 if(params.linked!==undefined&&typeof params.linked!=='boolean')fail('linked must be a boolean');
 const ids=Selection.resolve(project,params.clipIds,{linked:params.linked!==false}),selected=new Set(ids),clips=ids.map(id=>Guards.assertClipEditable(project,id));
 for(const c of project.clips)for(const effect of c.effects||[])if(effect.type==='transition'&&effect.parameters?.transitionType==='cross_dissolve'&&selected.has(c.id)!==selected.has(effect.parameters.targetClipId))fail('Select both sides of a transition for this batch edit, or remove the transition first.','PARTIAL_TRANSITION_SELECTION');
 if(type==='delete_clips'){
  project.clips=project.clips.filter(c=>!selected.has(c.id));project.animations=(project.animations||[]).filter(a=>!selected.has(a.clipId));project.layerGroups=(project.layerGroups||[]).filter(g=>!g.clipIds.some(id=>selected.has(id)));return{affectedIds:ids};
 }
 if(!Number.isSafeInteger(params.deltaTicks))fail('Batch movement requires an integer deltaTicks');
 for(const c of clips){if(Guards.sceneBound(c)||c.properties?.curved_typography)fail('Replan evidence-bound or curved typography before moving or duplicating it.','REVALIDATE_SAFE_LAYOUT_REQUIRED');if(c.startTick+params.deltaTicks<0)fail('Selected clips cannot move before the timeline start.','INVALID_START_TICK');}
 let changed=clips;
 if(type==='duplicate_clips'){
  if((project.layerGroups||[]).some(g=>g.clipIds.some(id=>selected.has(id))))fail('Ungroup layers before duplicating; their isolated compositing cannot be flattened.','UNGROUP_TO_DUPLICATE');
  const map=params.idMap;if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).length!==ids.length||ids.some(id=>typeof map[id]!=='string'||!map[id].trim())||new Set(Object.values(map)).size!==ids.length||Object.values(map).some(id=>project.clips.some(c=>c.id===id)))fail('Provide one unique unused new clip ID for every selected and linked clip.','INVALID_DUPLICATE_IDS');
  changed=clips.map(c=>{if(c.metadata?.captionSourceClipId&&!selected.has(c.metadata.captionSourceClipId))fail('Duplicate a source-bound caption together with its source video.','CAPTION_SOURCE_REQUIRED');const copy=structuredClone(c);copy.id=map[c.id];if(copy.metadata?.linkedAudioClipIds)copy.metadata.linkedAudioClipIds=copy.metadata.linkedAudioClipIds.filter(id=>map[id]).map(id=>map[id]);if(copy.metadata?.captionSourceClipId)copy.metadata.captionSourceClipId=map[copy.metadata.captionSourceClipId];for(const effect of copy.effects||[])if(effect.parameters?.transitionType==='cross_dissolve')effect.parameters.targetClipId=map[effect.parameters.targetClipId];return copy;});
  project.animations=(project.animations||[]).concat((project.animations||[]).filter(a=>selected.has(a.clipId)).map(a=>({...structuredClone(a),clipId:map[a.clipId]})));project.clips.push(...changed);
 }else if(type!=='move_clips')fail('Unsupported batch operation');
 if(params.targetTrackId!==undefined){if(type!=='move_clips'||params.clipIds.length!==1)fail('Cross-track batch moves require one primary clip; multiple selected clips retain their tracks.');const primary=changed.find(c=>c.id===params.clipIds[0]),track=project.tracks.find(t=>t.id===params.targetTrackId);kind(primary,track);primary.trackId=track.id;}
 for(const c of changed){kind(c,project.tracks.find(t=>t.id===c.trackId));c.startTick+=params.deltaTicks;}
 // Check final geometry only: sequential moves can collide with the old positions
 // of another selected clip even though the completed batch has no collision.
 for(const c of changed)for(const other of project.clips)if(c!==other&&c.trackId===other.trackId&&MediaTime.intervalsOverlap(c.startTick,c.durationTicks,other.startTick,other.durationTicks))fail(`Collision: batch edit overlaps ${c.id} and ${other.id}.`,'TRACK_COLLISION');
 project.timebase.durationTicks=Math.max(project.timebase.durationTicks,...changed.map(c=>c.startTick+c.durationTicks));return{affectedIds:type==='duplicate_clips'?changed.map(c=>c.id):ids};
}
module.exports={apply};
