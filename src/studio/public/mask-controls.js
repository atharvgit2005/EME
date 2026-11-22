/* Mask geometry is authored in the layer's local canvas, before its transform. */
(()=>{
 const NS='http://www.w3.org/2000/svg',canvas=document.getElementById('canvas'),toggle=document.getElementById('viewer-mask'),svg=document.createElementNS(NS,'svg'),note=document.createElement('div');
 svg.hidden=true;svg.setAttribute('hidden','');note.hidden=true;svg.id='viewer-mask-handles';svg.setAttribute('aria-label','Selected layer local mask handles');note.id='viewer-mask-note';note.setAttribute('role','status');canvas.append(svg,note);
 let enabled=false,drag=null,draft=null,selectedPoint=0,selectedClip=null,lastPathClick=null;
 const tools=document.createElement('div');tools.id='viewer-mask-path-tools';tools.hidden=true;tools.innerHTML='<span id=mask-point-label></span><button type=button data-path-command=add>Add point after</button><button type=button data-path-command=delete>Delete point</button><button type=button data-path-command=corner>Corner</button><button type=button data-path-command=smooth title="Aligns the two tangents once. Later handle drags remain independent.">Smooth once</button>';canvas.append(tools);
 const clip=()=>state?.project.clips.find(c=>c.id===selection),linked=()=>document.getElementById('link-toggle')?.getAttribute('aria-pressed');
 function unavailable(c){
  if(!c||!['video','graphic','text'].includes(c.type))return 'Select a visual layer in the timeline.';
  if((window.emeTimeline?.selectedIds().length||0)>1)return 'Select one layer to edit its mask.';
  if(mode!=='source')return 'Open the Timeline viewer to edit a mask.';
  if(working||state.busy||state.proposal)return 'Finish the current edit or proposal first.';
  if(window.emePlayback?.isRunning())return 'Pause playback to edit the mask.';
  if(cursor*120000<c.startTick||cursor*120000>=c.startTick+c.durationTicks)return 'Move the playhead inside the selected clip.';
  const track=state.project.tracks.find(t=>t.id===c.trackId);
  if(track?.locked||c.metadata?.protected||c.metadata?.editable===false)return 'This layer is protected or its track is locked.';
  if(track?.muted||track?.visible===false)return 'Enable the selected track output first.';
  if(c.properties?.subject_safe||c.properties?.face_safe?.required)return 'Replan this scene-verified title before changing its mask.';
  if(state.project.layerGroups?.some(g=>g.clipIds.includes(c.id)))return 'Ungroup this layer before using on-canvas mask handles.';
  if(state.project.animations?.some(a=>a.clipId===c.id&&(a.property.startsWith('transform.')||a.property.startsWith('properties.layer_mask.'))))return 'Use Keyframes for animated masks or transforms; these handles edit static masks only.';
  if((c.effects||[]).some(e=>e.type==='transition')||state.project.clips.some(v=>(v.effects||[]).some(e=>e.type==='transition'&&e.parameters?.targetClipId===c.id)))return 'Finish or remove the dissolve before editing this mask.';
  if(c.properties?.curved_typography?.animation?.type&&c.properties.curved_typography.animation.type!=='none')return 'Pause this animated typography design and edit its mask in the inspector.';
  if(!c.properties?.layer_mask)return 'Apply a rectangle, ellipse or freeform path mask in the Inspector first, then drag it here.';
  try{window.emeMaskGeometry.mapping(state.project.canvas,c.transform);}catch(e){return e.message;}
  return '';
 }
 function element(name,attributes,parent=svg){const el=document.createElementNS(NS,name);for(const[k,v]of Object.entries(attributes))el.setAttribute(k,v);parent.appendChild(el);return el;}
 function contextChanged(){return !drag||state.project.revision!==drag.revision||selection!==drag.id||!!unavailable(clip())||canvas.clientWidth!==drag.width||canvas.clientHeight!==drag.height||window.innerWidth!==drag.viewportWidth||window.innerHeight!==drag.viewportHeight||canvas.getBoundingClientRect().left!==drag.canvasLeft||canvas.getBoundingClientRect().top!==drag.canvasTop||linked()!==drag.linked||cursor!==drag.cursor;}
 function render(){
  if(!state)return;if(drag&&contextChanged()){cancel();return;}
  const c=clip(),reason=unavailable(c);toggle.classList.toggle('selected',enabled);toggle.setAttribute('aria-pressed',String(enabled));toggle.title=enabled?(reason||'Drag the center to move the local mask; corners resize around its center. Escape cancels.'):'Show local mask handles for the selected static layer';
  svg.replaceChildren();tools.hidden=true;svg.hidden=!enabled||!!reason;svg.toggleAttribute('hidden',svg.hidden);note.hidden=!enabled;
  if(selectedClip!==c?.id){selectedClip=c?.id;selectedPoint=0;}if(!enabled)return;if(reason){note.textContent=reason;return;}
  const p=state.project,m=draft?.id===c.id?draft.mask:c.properties.layer_mask,g=window.emeMaskGeometry.geometry(p.canvas,c.transform,m),ratio=canvas.clientWidth/p.canvas.width;
  if(m.shape==='path'){selectedPoint=Math.min(selectedPoint,m.points.length-1);tools.hidden=false;tools.querySelector('#mask-point-label').textContent=`Point ${selectedPoint+1} / ${m.points.length}`;tools.querySelector('[data-path-command=add]').disabled=m.points.length>=32;tools.querySelector('[data-path-command=delete]').disabled=m.points.length<=3;}
  note.textContent=`Local mask · center ${(m.cx*100).toFixed(1)}%, ${(m.cy*100).toFixed(1)}% · size ${(m.width*100).toFixed(1)}% × ${(m.height*100).toFixed(1)}%${m.shape==='path'?' · Drag points/tangents; double-click an edge to add a point.':''}`;
  svg.setAttribute('viewBox',`0 0 ${p.canvas.width} ${p.canvas.height}`);svg.setAttribute('preserveAspectRatio','none');
  element('polygon',{points:g.localCanvas.map(q=>`${q.x},${q.y}`).join(' '),fill:'none',stroke:'#78c6e0','stroke-width':1/ratio,'stroke-dasharray':`${4/ratio} ${4/ratio}`,opacity:.4});
  if(m.shape==='path')element('path',{d:window.emeLayerMask.pathSvg(m,p.canvas.width,p.canvas.height),transform:`matrix(${g.matrix.join(' ')})`,fill:'transparent',stroke:'#78c6e0','stroke-width':1.5,'vector-effect':'non-scaling-stroke','data-mask-action':'move','data-mask-path':'true'});
  else if(m.shape==='ellipse')element('ellipse',{cx:m.cx*p.canvas.width,cy:m.cy*p.canvas.height,rx:m.width*p.canvas.width/2,ry:m.height*p.canvas.height/2,transform:`matrix(${g.matrix.join(' ')})`,fill:'transparent',stroke:'#78c6e0','stroke-width':1.5,'vector-effect':'non-scaling-stroke','data-mask-action':'move'});
  else element('polygon',{points:g.corners.map(q=>`${q.x},${q.y}`).join(' '),fill:'transparent',stroke:'#78c6e0','stroke-width':1.5/ratio,'data-mask-action':'move'});
  // Large/rotated masks can put their real corners outside the clipped viewer.
  // Keep draggable grips at its edge, with connectors to the true geometry.
  const grip=q=>{const pad=9/ratio,v={x:Math.max(pad,Math.min(p.canvas.width-pad,q.x)),y:Math.max(pad,Math.min(p.canvas.height-pad,q.y))};if(v.x!==q.x||v.y!==q.y)element('line',{x1:v.x,y1:v.y,x2:q.x,y2:q.y,stroke:'#78c6e0','stroke-width':1/ratio,'stroke-dasharray':`${3/ratio} ${3/ratio}`});return v;};
  const centerGrip=grip(g.center);element('circle',{cx:centerGrip.x,cy:centerGrip.y,r:7/ratio,fill:'#171717',stroke:'#78c6e0','stroke-width':1.5/ratio,'data-mask-action':'move','data-mask-center':'true'});
  if(m.shape==='path'){
   const screen=q=>{const v=window.emeMaskGeometry.localPoint(m,q);return g.forward(v.x,v.y);};
   m.points.forEach((q,i)=>{const a=screen(q);if(i===selectedPoint)for(const kind of ['in','out']){const h=screen(q[kind]),v=grip(h);element('line',{x1:a.x,y1:a.y,x2:h.x,y2:h.y,stroke:'#f4c579','stroke-width':1/ratio});element('circle',{cx:v.x,cy:v.y,r:4.5/ratio,fill:'#171717',stroke:'#f4c579','stroke-width':1.5/ratio,'data-mask-action':kind,'data-mask-point':i});}const v=grip(a);element('circle',{cx:v.x,cy:v.y,r:5.5/ratio,fill:i===selectedPoint?'#78c6e0':'#171717',stroke:'#78c6e0','stroke-width':1.5/ratio,'data-mask-action':'anchor','data-mask-point':i});});
  }
  if(m.shape!=='path')g.corners.forEach((q,i)=>{const v=grip(q);element('rect',{x:v.x-5/ratio,y:v.y-5/ratio,width:10/ratio,height:10/ratio,fill:'#171717',stroke:'#78c6e0','stroke-width':1.5/ratio,'data-mask-action':'resize','data-mask-corner':i});});
 }
 function pointer(e){const r=canvas.getBoundingClientRect(),p=state.project.canvas;return{x:(e.clientX-r.left)*p.width/r.width,y:(e.clientY-r.top)*p.height/r.height};}
 svg.addEventListener('pointerdown',e=>{const handle=e.target.closest('[data-mask-action]'),c=clip();if(!handle||unavailable(c))return;e.preventDefault();e.stopPropagation();const map=window.emeMaskGeometry.mapping(state.project.canvas,c.transform);drag={id:c.id,kind:handle.dataset.maskAction,index:Number(handle.dataset.maskPoint),corner:Number(handle.dataset.maskCorner),map,start:map.inverse(pointer(e)),base:structuredClone(c.properties.layer_mask),revision:state.project.revision,pointerId:e.pointerId,width:canvas.clientWidth,height:canvas.clientHeight,viewportWidth:window.innerWidth,viewportHeight:window.innerHeight,canvasLeft:canvas.getBoundingClientRect().left,canvasTop:canvas.getBoundingClientRect().top,linked:linked(),cursor};if(['anchor','in','out'].includes(drag.kind))selectedPoint=drag.index;draft={id:c.id,mask:structuredClone(drag.base)};if(drag.kind!=='move')render();svg.setPointerCapture(e.pointerId);});
 svg.addEventListener('pointermove',e=>{if(!drag)return;if(contextChanged()){cancel();return;}const local=drag.map.inverse(pointer(e));const corner={x:drag.base.cx+[-1,1,1,-1][drag.corner]*drag.base.width/2+(local.x-drag.start.x),y:drag.base.cy+[-1,-1,1,1][drag.corner]*drag.base.height/2+(local.y-drag.start.y)};draft.mask=['anchor','in','out'].includes(drag.kind)?window.emeMaskGeometry.movePoint(drag.base,drag.index,drag.kind,{x:(local.x-drag.start.x)/drag.base.width,y:(local.y-drag.start.y)/drag.base.height}):drag.kind==='move'?window.emeMaskGeometry.move(drag.base,drag.start,local):window.emeMaskGeometry.resize(drag.base,corner,drag.corner);window.emeCompositor.render();});
 svg.addEventListener('pointerup',async e=>{if(!drag)return;if(contextChanged()){cancel();return;}const d=drag,next=structuredClone(draft.mask);drag=null;if(svg.hasPointerCapture(e.pointerId))svg.releasePointerCapture(e.pointerId);if(JSON.stringify(next)===JSON.stringify(d.base)){draft=null;if(d.kind!=='move')render();else if(d.base.shape==='path'){const click={id:d.id,revision:d.revision,time:performance.now(),point:pointer(e)};if(lastPathClick?.id===d.id&&lastPathClick.revision===d.revision&&click.time-lastPathClick.time<450&&Math.hypot(click.point.x-lastPathClick.point.x,click.point.y-lastPathClick.point.y)<6*state.project.canvas.width/canvas.clientWidth){lastPathClick=null;await insertAt(click.point);}else lastPathClick=click;}return;}lastPathClick=null;try{if(JSON.stringify(next)!==JSON.stringify(d.base)&&state.project.revision===d.revision)await window.emeEditor.edit({action:'mask',clipId:d.id,mask:next});}finally{draft=null;window.emeCompositor.render();render();}});
 async function changePath(command){const c=clip(),reason=unavailable(c);if(reason){toast(reason);return;}if(drag||c.properties.layer_mask.shape!=='path')return;try{const m=c.properties.layer_mask,G=window.emeMaskGeometry;let next;if(command==='add'){next=G.splitPoint(m,selectedPoint);selectedPoint++;}else if(command==='delete'){next=G.removePoint(m,selectedPoint);selectedPoint=Math.min(selectedPoint,next.points.length-1);}else next=G.pointMode(m,selectedPoint,command==='smooth');await window.emeEditor.edit({action:'mask',clipId:c.id,mask:next});}catch(e){toast(e.message);}render();}
 tools.addEventListener('click',e=>{const button=e.target.closest('[data-path-command]');if(button){e.stopPropagation();changePath(button.dataset.pathCommand);}});
 async function insertAt(point){const c=clip();if(!enabled||unavailable(c)||drag||c.properties.layer_mask.shape!=='path')return;try{const m=c.properties.layer_mask,G=window.emeMaskGeometry,map=G.mapping(state.project.canvas,c.transform),near=G.nearestEdge(m,point,q=>{const v=G.localPoint(m,q);return map.forward(v.x,v.y);});if(near.distance>12*state.project.canvas.width/canvas.clientWidth||near.t<.01||near.t>.99)return;const next=G.splitPoint(m,near.index,near.t);selectedPoint=near.index+1;await window.emeEditor.edit({action:'mask',clipId:c.id,mask:next});}catch(error){toast(error.message);}render();}
 // Pointer capture retargets click events to the overlay, so recognize a double
 // click from two stationary pointer releases instead of relying on dblclick.
 canvas.addEventListener('dblclick',e=>{if(enabled){e.preventDefault();e.stopPropagation();}});

 function cancel(){lastPathClick=null;const d=drag;drag=null;draft=null;if(d&&svg.hasPointerCapture(d.pointerId))svg.releasePointerCapture(d.pointerId);window.emeCompositor?.render();render();}
 function disable(){enabled=false;if(drag||draft)cancel();else render();}
 svg.addEventListener('pointercancel',cancel);document.addEventListener('keydown',e=>{if(e.key==='Escape'&&drag){e.preventDefault();e.stopImmediatePropagation();cancel();}},true);
 toggle.onclick=()=>{const next=!enabled;if(next)window.emeViewerControls?.disable();enabled=next;window.emePlayback?.pause();render();if(enabled&&unavailable(clip()))toast(unavailable(clip()));};
 document.getElementById('link-toggle')?.addEventListener('click',()=>{if(drag)cancel();});
 window.addEventListener('resize',()=>{if(drag)cancel();else render();});
 window.emeMaskControls={render,disable,value:(c,fallback)=>draft?.id===c.id?draft.mask:fallback,isDragging:()=>!!drag};
})();
