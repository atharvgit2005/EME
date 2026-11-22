/* Single-level, isolated visual-layer groups shared by Studio and native export. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.emeLayerGroups=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const DEFAULT_TRANSFORM={x:0,y:0,scaleX:1,scaleY:1,rotation:0,opacity:1};
 function invalid(message){throw Object.assign(new Error(message),{code:'INVALID_LAYER_GROUP'});}
 function normalizeTransform(value={}){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!Object.hasOwn(DEFAULT_TRANSFORM,k)))invalid('Group transform accepts x, y, scaleX, scaleY, rotation and opacity');
  const t={...DEFAULT_TRANSFORM,...value};for(const [k,v]of Object.entries(t))if(!Number.isFinite(v))invalid('Group transform requires finite numbers: '+k);
  if(t.scaleX<=0||t.scaleY<=0||t.scaleX>4||t.scaleY>4||t.opacity<0||t.opacity>1||Math.abs(t.rotation)>36000)invalid('Group scales must be >0 through 4; opacity 0–1; rotation within ±36000 degrees');
  return t;
 }
 function isIdentity(t){const n=normalizeTransform(t);return Object.entries(DEFAULT_TRANSFORM).every(([k,v])=>n[k]===v);}
 function orderedClips(project){const tracks=new Map((project.tracks||[]).map(t=>[t.id,t]));return(project.clips||[]).filter(c=>c.type!=='audio').slice().sort((a,b)=>(tracks.get(a.trackId)?.zIndex??0)-(tracks.get(b.trackId)?.zIndex??0)||a.startTick-b.startTick||a.id.localeCompare(b.id));}
 function validateProject(project){
  if(project.layerGroups===undefined)return true;
  if(!Array.isArray(project.layerGroups)||project.layerGroups.length>200)invalid('At most 200 visual layer groups are supported');
  const ordered=orderedClips(project),indices=new Map(ordered.map((c,i)=>[c.id,i])),ids=new Set(),members=new Set();
  for(const g of project.layerGroups){
   if(!g||typeof g!=='object'||Array.isArray(g)||Object.keys(g).some(k=>!['id','name','clipIds','transform'].includes(k)))invalid('Groups are single-level and accept id, name, clipIds and transform');
   if(typeof g.id!=='string'||!g.id.trim()||ids.has(g.id))invalid('Group IDs must be nonempty and unique');ids.add(g.id);
   if(typeof g.name!=='string'||!g.name.trim()||g.name.length>100)invalid('Group name must contain 1–100 characters');
   if(!Array.isArray(g.clipIds)||g.clipIds.length<2||new Set(g.clipIds).size!==g.clipIds.length)invalid('A group requires at least two distinct visual clips');
   const positions=[];for(const id of g.clipIds){if(!indices.has(id))invalid('Group member is missing or not a visual clip: '+id);if(members.has(id))invalid('A clip cannot belong to multiple groups: '+id);members.add(id);positions.push(indices.get(id));}
   positions.sort((a,b)=>a-b);if(positions.at(-1)-positions[0]+1!==positions.length)invalid('Group members must be contiguous in visual paint order; ungroup before interleaving layers');
   normalizeTransform(g.transform);
  }
  return true;
 }
 function paintUnits(project,{includeMuted=false}={}){
  validateProject(project);const tracks=new Map((project.tracks||[]).map(t=>[t.id,t])),byClip=new Map(),seen=new Set(),units=[];
  for(const group of project.layerGroups||[])for(const id of group.clipIds)byClip.set(id,group);
  const clips=orderedClips(project).filter(c=>includeMuted||!tracks.get(c.trackId)?.muted);
  for(const clip of clips){const group=byClip.get(clip.id);if(!group)units.push({kind:'clip',clip});else if(!seen.has(group.id)){seen.add(group.id);units.push({kind:'group',group,clips:clips.filter(c=>byClip.get(c.id)===group)});}}
  return units;
 }
 return{DEFAULT_TRANSFORM,normalizeTransform,isIdentity,orderedClips,validateProject,paintUnits};
});
