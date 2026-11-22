/** Mutation invariants shared by core execution and manual/batch planners.
 * Validate the original state and the complete candidate, including indirect
 * changes (ripple neighbours, groups, track visibility and animation channels).
 */
const {isDeepStrictEqual:equal}=require('node:util');
function reject(message,code){throw Object.assign(new Error(message),{code});}
function protectedClip(clip){
  if (!clip || typeof clip !== 'object') return false;
  return Boolean(
    clip.protected === true ||
    clip.locked === true ||
    clip.metadata?.protected === true ||
    clip.metadata?.editable === false ||
    clip.properties?.protected === true ||
    clip.properties?.locked === true
  );
}
function sceneBound(clip){return !!clip?.properties?.subject_safe||!!clip?.properties?.face_safe?.required;}
function assertClipEditable(project,clipOrId){
 const clip=typeof clipOrId==='string'
   ? ((project.clips||[]).find(c=>c.id===clipOrId) || (project.cues||[]).find(c=>c.id===clipOrId))
   : clipOrId;
 if(!clip)reject('Clip not found','CLIP_NOT_FOUND');
 if(clip.trackId && (project.tracks||[]).find(t=>t.id===clip.trackId)?.locked)reject(`Cannot modify locked track "${clip.trackId}"`,'TRACK_LOCKED');
 if(protectedClip(clip))reject(`Protected clip "${clip.id}" cannot be modified`,'PROTECTED_CLIP');
 return clip;
}
function preflight(project,operation,params){
 if(!Array.isArray(project?.clips) && !Array.isArray(project?.cues))return;
 const ids=new Set([params?.clipId,params?.targetClipId,params?.cueId].filter(id=>typeof id==='string'));
 if(Array.isArray(params?.clipIds))for(const id of params.clipIds)ids.add(id);
 if(Array.isArray(params?.cueIds))for(const id of params.cueIds)ids.add(id);
 if(params?.groupId)for(const id of project.layerGroups?.find(g=>g.id===params.groupId)?.clipIds||[])ids.add(id);
 for(const id of ids){
   const clip=(project.clips||[]).find(c=>c.id===id) || (project.cues||[]).find(c=>c.id===id);
   if(clip)assertClipEditable(project,clip);
 }
}
function trackAppearance(project,id){const t=(project.tracks||[]).find(t=>t.id===id);return t?{id:t.id,kind:t.kind,zIndex:t.zIndex,muted:!!t.muted,visible:t.visible!==false}:null;}
function channels(project,id){return(project.animations||[]).filter(a=>a.clipId===id);}
function groups(project,id){return(project.layerGroups||[]).filter(g=>g.clipIds?.includes(id));}
function boundAssets(project,clip){const ids=new Set([clip?.assetId,clip?.source?.assetId,clip?.typography?.fontAssetId].filter(Boolean));return(project.assets||[]).filter(a=>ids.has(a.id));}
function globalAppearance(project){return{canvas:project.canvas,fps:project.timebase?.fps,colorGrade:project.colorGrade};}
function sceneComposition(project){
 const clips=(project.clips||[]).filter(c=>!['audio','text'].includes(c.type)),ids=new Set(clips.map(c=>c.id)),tracks=new Set(clips.map(c=>c.trackId));
 return{canvas:project.canvas,timebase:project.timebase,colorGrade:project.colorGrade,clips,tracks:(project.tracks||[]).filter(t=>tracks.has(t.id)),animations:(project.animations||[]).filter(a=>ids.has(a.clipId)),layerGroups:project.layerGroups||[],assets:(project.assets||[]).filter(a=>clips.some(c=>c.assetId===a.id||c.source?.assetId===a.id))};
}
function postflight(before,after,operation){
 if(operation?.type==='create_project'&&before?.id!==after?.id)return;
 if(Array.isArray(before?.cues)){
  const nextCues=new Map((after?.cues||[]).map(c=>[c.id,c]));
  for(const oldCue of before.cues){
   if(protectedClip(oldCue)){
    const currentCue=nextCues.get(oldCue.id);
    if(!currentCue||!equal(oldCue,currentCue))assertClipEditable(before,oldCue);
   }
  }
 }
 if(!Array.isArray(before?.clips))return;
 const next=new Map((after.clips||[]).map(c=>[c.id,c]));
 for(const old of before.clips){
  const current=next.get(old.id),contentChanged=!equal(old,current)||!equal(channels(before,old.id),channels(after,old.id))||!equal(groups(before,old.id),groups(after,old.id));
  const appearanceChanged=!equal(boundAssets(before,old),boundAssets(after,current))||!equal(trackAppearance(before,old.trackId),trackAppearance(after,current?.trackId||old.trackId))||(!['audio'].includes(old.type)&&!equal(globalAppearance(before),globalAppearance(after)));
  if(contentChanged||appearanceChanged)assertClipEditable(before,old);
 }
 // Deleting a verified title is allowed, so an editor can remove its proof,
 // edit the footage, and request fresh placement. Its continued existence
 // requires unchanged title content/channels and the bound visual composition.
 const retainedGuards=before.clips.filter(c=>sceneBound(c)&&next.has(c.id));
 for(const old of retainedGuards){
  const current=next.get(old.id);
  if(!equal(old,current)||!equal(channels(before,old.id),channels(after,old.id))||!equal(trackAppearance(before,old.trackId),trackAppearance(after,current.trackId)))
   reject('This edit would invalidate verified title placement; delete the title and replan it before changing its content, layer or timing','REVALIDATE_SAFE_LAYOUT_REQUIRED');
 }
 if(retainedGuards.length&&!equal(sceneComposition(before),sceneComposition(after)))
  reject('This edit would invalidate verified scene placement; delete the title, edit the footage, then replan it','REVALIDATE_SAFE_LAYOUT_REQUIRED');
}
module.exports={protectedClip,sceneBound,assertClipEditable,preflight,postflight};
