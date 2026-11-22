/* Single-level isolated layer groups. Edits use the Studio undoable command path. */
(()=>{
 const fields=[['x','Position X',0,1,'px'],['y','Position Y',0,1,'px'],['scaleX','Scale X',1,100,'%'],['scaleY','Scale Y',1,100,'%'],['rotation','Rotation',0,1,'°'],['opacity','Opacity',1,100,'%']];
 const find=(p,c)=>(p.layerGroups||[]).find(g=>g.clipIds.includes(c.id));
 function markup(clip,p){
  if(clip.type==='audio')return '';
  const g=find(p,clip),h=v=>escape(String(v));
  if(!g){const members=new Set((p.layerGroups||[]).flatMap(g=>g.clipIds));const choices=p.clips.filter(c=>c.type!=='audio'&&c.id!==clip.id&&!members.has(c.id)).sort((a,b)=>p.tracks.find(t=>t.id===a.trackId).zIndex-p.tracks.find(t=>t.id===b.trackId).zIndex||a.startTick-b.startTick||a.id.localeCompare(b.id));
   return `<section class="inspector-section"><h4>Layer group</h4><p class="small muted">Group adjacent layers to transform and fade their combined image. The selected layer is included.</p><div class="field-row"><label for="group-name">Name</label><input id="group-name" maxlength="100" value="Layer group" data-edit-control></div><div id="group-members">${choices.map(c=>`<label class="field-row"><input type="checkbox" value="${h(c.id)}" data-edit-control><span>${h(c.typography?.text?.replaceAll('\n',' ')||c.id)}</span></label>`).join('')||'<p class="small muted">Add another visual layer to create a group.</p>'}</div><button id="group-create" type="button" class="quiet" data-edit-control>Create group</button></section>`;
  }
  const t=g.transform||{},bound=4*Math.max(p.canvas.width,p.canvas.height);
  return `<section class="inspector-section"><h4>Group · ${h(g.name)}</h4><p class="small muted">${g.clipIds.length} layers · group opacity applies once to their combined image.</p>${fields.map(([k,label,fallback,factor,unit])=>{const scale=k.startsWith('scale'),min=scale?1:k==='opacity'?0:k==='rotation'?-360:-bound,max=scale?400:k==='opacity'?100:k==='rotation'?360:bound;return `<div class="field-row"><label for="group-${k}">${label}</label><input id="group-${k}" type="number" value="${h((t[k]??fallback)*factor)}" min="${min}" max="${max}" step="any" data-edit-control><span class="unit">${unit}</span></div>`}).join('')}<div class="field-row"><button id="group-apply" type="button" class="quiet" data-edit-control>Apply group transform</button><button id="group-reset" type="button" class="quiet" data-edit-control>Reset transform</button></div><button id="group-ungroup" type="button" class="quiet" data-edit-control>Ungroup layers</button><p class="small muted">Reset the group transform before ungrouping. Child edits remain intact. Undo restores either action. Nested groups are not supported.</p></section>`;
 }
 function mount(clip,p,run){
  const g=find(p,clip),id=x=>document.getElementById(x);
  if(!g){if(id('group-create'))id('group-create').onclick=()=>run({action:'group_layers',name:id('group-name').value.trim()||'Layer group',clipIds:[clip.id,...Array.from(id('group-members').querySelectorAll('input:checked'),e=>e.value)]});return;}
  id('group-apply').onclick=()=>{try{const transform={};for(const[k,,fallback,factor]of fields){const input=id('group-'+k);if(!input.reportValidity()||input.value==='')return;const v=Number(input.value)/factor;if(v!==(g.transform?.[k]??fallback))transform[k]=v;}if(Object.keys(transform).length)run({action:'group_transform',groupId:g.id,transform});}catch(e){toast(e.message)}};
  id('group-reset').onclick=()=>run({action:'group_transform',groupId:g.id,transform:{x:0,y:0,scaleX:1,scaleY:1,rotation:0,opacity:1}});
  id('group-ungroup').onclick=()=>run({action:'ungroup_layers',groupId:g.id});
 }
 function controls(clip,p){const g=find(p,clip),byId=id=>document.getElementById(id);if(!g)return;
  const protectedMember=g.clipIds.some(id=>{const c=p.clips.find(c=>c.id===id);return !c||p.tracks.find(t=>t.id===c.trackId)?.locked||c.metadata?.protected||c.metadata?.editable===false||c.properties?.subject_safe||c.properties?.face_safe?.required});
  for(const id of ['group-apply','group-reset','group-ungroup'])if(byId(id))byId(id).disabled ||= protectedMember;
  const identity=window.emeLayerGroups.isIdentity(g.transform);
  if(byId('group-reset'))byId('group-reset').disabled ||= identity;
  if(byId('group-ungroup'))byId('group-ungroup').disabled ||= !identity;
 }
 window.emeGroupControls={markup,mount,controls};
})();
