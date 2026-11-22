/* Manual visual fades and existing-overlap dissolves. Actions remain canonical edits. */
(()=>{
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const byId=id=>document.getElementById(id),seconds=t=>Number((t/120000).toFixed(6));
 function markup(clip,p){if(clip.type==='audio')return'';
  const fades=clip.properties?.opacity_fades||{fadeInTicks:0,fadeOutTicks:0},effect=(clip.effects||[]).find(e=>window.emeTransitions?.isDissolve(e)),v=effect?.parameters;
  const targetLabel=c=>{const asset=p.assets.find(a=>a.id===(c.source?.assetId||c.assetId)),media=state?.media?.find(m=>m.id===asset?.id),name=media?.name||asset?.metadata?.name||asset?.src?.split(/[\\/]/).at(-1)||c.id;return name+' · '+seconds(c.startTick)+'s';};
  const targets=p.clips.filter(c=>c.type==='video'&&c.id!==clip.id&&c.startTick>clip.startTick);
  const field=(id,label,value,max)=>`<div class="field-row"><label for="${id}">${label}</label><input id="${id}" type="number" min="0" max="${max}" step="any" value="${value}" data-edit-control><span>s</span></div>`;
  return `<section class="inspector-section"><h4>Visual fades</h4>${fades.domain?`<p id="inherited-fades-info" class="small muted">Original fade timing is preserved after a trim or split (fade in ${seconds(fades.fadeInTicks)}s, fade out ${seconds(fades.fadeOutTicks)}s). Applying below replaces it with new fades at this clip’s current edges.</p>`:''}${field('visual-fade-in',fades.domain?'New fade in':'Fade in',seconds(fades.domain?0:fades.fadeInTicks),seconds(clip.durationTicks))}${field('visual-fade-out',fades.domain?'New fade out':'Fade out',seconds(fades.domain?0:fades.fadeOutTicks),seconds(clip.durationTicks))}<button id="visual-fades-save" type="button" class="quiet" data-edit-control>${fades.domain?'Replace inherited fades':'Apply fades'}</button><p class="small muted">Linear opacity at this clip’s edges. Zero removes a fade. Timing is snapped to output frames; the clip and source range stay in place.</p>${clip.type==='video'?`<h4>Cross dissolve</h4><div class="field-row"><label for="dissolve-target">Incoming clip</label><select id="dissolve-target" data-edit-control>${targets.map(c=>`<option value="${esc(c.id)}"${v?.targetClipId===c.id?' selected':''}>${esc(targetLabel(c))}</option>`).join('')}</select></div>${field('dissolve-duration','Overlap duration',seconds(v?.durationTicks??120000/2),seconds(clip.durationTicks))}<div class="field-row"><button id="dissolve-save" class="quiet" type="button" data-edit-control>Apply dissolve</button><button id="dissolve-remove" class="quiet" type="button" data-edit-control>Remove dissolve</button></div><p class="small muted">Uses an existing overlap: incoming video must be above outgoing, with full-frame opaque coverage. Source handles are never extended. Remove the dissolve before changing its overlap.</p><label class="field-row"><span>Crossfade linked audio</span><input id="overlap-audio" type="checkbox" checked data-edit-control></label><button id="dissolve-create-overlap" class="quiet" type="button" data-edit-control>Create overlap + dissolve</button><p class="small muted">For the final adjacent video pair: moves incoming footage and linked audio/captions earlier by this duration. Source ranges stay unchanged; an empty trailing tail is shortened. Linked audio keeps its gain unless crossfade is checked.</p>`:''}</section>`;
 }
 function mount(clip,p,run){if(clip.type==='audio')return;
  const ticks=id=>{const input=byId(id);if(!input.reportValidity()||input.value==='')throw Error('Enter a valid duration');return Math.round(Number(input.value)*120000);};
  const click=(id,fn)=>{const b=byId(id);if(b)b.onclick=()=>{try{fn();}catch(e){toast(e.message)}};};
  click('visual-fades-save',()=>run({action:'set_clip_fades',fadeInTicks:ticks('visual-fade-in'),fadeOutTicks:ticks('visual-fade-out')}));
  click('dissolve-save',()=>run({action:'set_transition',targetClipId:byId('dissolve-target').value,durationTicks:ticks('dissolve-duration')}));
  click('dissolve-create-overlap',()=>run({action:'create_overlap_transition',targetClipId:byId('dissolve-target').value,durationTicks:ticks('dissolve-duration'),crossfadeAudio:byId('overlap-audio').checked}));
  if(byId('dissolve-target'))byId('dissolve-target').onchange=()=>controls(clip,p);
  click('dissolve-remove',()=>run({action:'remove_transition'}));
  controls(clip,p);
 }
 function controls(clip,p){if(clip?.type==='audio')return;const disabled=!!(working||state?.busy||state?.proposal||p.tracks.find(t=>t.id===clip?.trackId)?.locked||clip?.metadata?.protected||clip?.metadata?.editable===false||clip?.properties?.subject_safe||clip?.properties?.face_safe?.required||clip?.properties?.curved_typography);
  for(const id of ['visual-fade-in','visual-fade-out','visual-fades-save','dissolve-target','dissolve-duration','dissolve-save','overlap-audio'])if(byId(id))byId(id).disabled=disabled;
  if(byId('dissolve-save'))byId('dissolve-save').disabled=disabled||!byId('dissolve-target')?.value;
  if(byId('dissolve-create-overlap')){const target=p.clips.find(c=>c.id===byId('dissolve-target')?.value);byId('dissolve-create-overlap').disabled=disabled||!target||target.startTick!==clip.startTick+clip.durationTicks;}
  if(byId('dissolve-remove'))byId('dissolve-remove').disabled=disabled||!(clip.effects||[]).some(e=>window.emeTransitions?.isDissolve(e));
 }
 window.emeTransitionControls={markup,mount,controls};
})();
