/* Direct manipulation of ordinary static visual layers. The committed edit is
 * still the canonical revision-checked command; preview drafts never enter state. */
(() => {
  const NS='http://www.w3.org/2000/svg', canvas=document.getElementById('canvas'),toggle=document.getElementById('viewer-handles');
  const svg=document.createElementNS(NS,'svg');svg.id='viewer-transform-handles';svg.setAttribute('aria-label','Selected layer transform handles');canvas.appendChild(svg);
  let enabled=false,drag=null,draft=null,revision=null;const boundsCache=new Map();
  const clip=()=>state?.project.clips.find(c=>c.id===selection);
  function unavailable(c){
    if(!c||c.type==='audio')return 'Select a visual clip in the timeline.';
    if((window.emeTimeline?.selectedIds().length||0)>1)return 'Select one layer for viewer handles, or group the selected layers first.';
    if(mode!=='source')return 'Open the Timeline viewer to transform a layer.';
    if(working||state.busy||state.proposal)return 'Finish the current edit or proposal first.';
    if(window.emePlayback?.isRunning())return 'Pause playback to transform a layer.';
    if(cursor*120000<c.startTick||cursor*120000>=c.startTick+c.durationTicks)return 'Move the playhead inside the selected clip.';
    if(state.project.tracks.find(t=>t.id===c.trackId)?.locked||c.metadata?.protected||c.metadata?.editable===false)return 'This layer is protected or its track is locked.';
    if(state.project.tracks.find(t=>t.id===c.trackId)?.muted)return 'Enable the selected track output first.';
    if((c.effects||[]).some(e=>e.type==='transition')||state.project.clips.some(v=>(v.effects||[]).some(e=>e.type==='transition'&&e.parameters?.targetClipId===c.id)))return 'Remove the full-frame dissolve before changing this layer transform.';
    if(c.properties?.curved_typography)return 'Replan the curved typography geometry before changing its transform.';
    if(c.properties?.subject_safe||c.properties?.face_safe?.required)return 'This title needs scene replanning before its placement can change.';
    if(state.project.layerGroups?.some(g=>g.clipIds.includes(c.id)))return 'Use the group transform controls for grouped layers.';
    if(state.project.animations?.some(a=>a.clipId===c.id&&a.property.startsWith('transform.')))return 'Use Keyframes to transform an animated layer.';
    return '';
  }
  function sourceBounds(c){
    const p=state.project,img=canvas.querySelector(`[data-visual-layer="${CSS.escape(c.id)}"] img`);
    if(!img)return {x:0,y:0,w:p.canvas.width,h:p.canvas.height};
    const key=img.src;if(boundsCache.has(key))return boundsCache.get(key);
    if(!img.complete||!img.naturalWidth){img.addEventListener('load',render,{once:true});return null;}
    const w=Math.min(512,p.canvas.width),h=Math.max(1,Math.round(w*p.canvas.height/p.canvas.width)),off=document.createElement('canvas');off.width=w;off.height=h;const ctx=off.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0,w,h);const rgba=ctx.getImageData(0,0,w,h).data;let x0=w,y0=h,x1=-1,y1=-1;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(rgba[(y*w+x)*4+3]>8){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y)}
    const b=x1<0?null:{x:x0*p.canvas.width/w,y:y0*p.canvas.height/h,w:(x1+1-x0)*p.canvas.width/w,h:(y1+1-y0)*p.canvas.height/h};if(boundsCache.size>32)boundsCache.clear();boundsCache.set(key,b);return b;
  }
  function geometry(c){const p=state.project,t={x:0,y:0,scaleX:1,scaleY:1,rotation:0,...c.transform,...(draft?.id===c.id?draft.transform:{})},b=sourceBounds(c);if(!b)return null;const angle=t.rotation*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle),cx=p.canvas.width/2+t.x,cy=p.canvas.height/2+t.y;
    const point=(x,y)=>{x=(x-p.canvas.width/2)*t.scaleX;y=(y-p.canvas.height/2)*t.scaleY;return{x:cx+x*cos-y*sin,y:cy+x*sin+y*cos}};
    const corners=[point(b.x,b.y),point(b.x+b.w,b.y),point(b.x+b.w,b.y+b.h),point(b.x,b.y+b.h)],mid=point(b.x+b.w/2,b.y),ratio=canvas.clientWidth/p.canvas.width;
    return {t,corners,center:{x:cx,y:cy},rotationHandle:{x:mid.x-Math.sin(angle)*28/ratio,y:mid.y+Math.cos(angle)*28/ratio},mid,ratio};
  }
  function element(name,attributes){const el=document.createElementNS(NS,name);for(const[k,v]of Object.entries(attributes))el.setAttribute(k,v);svg.appendChild(el);return el}
  function render(){
    if(!state)return;const c=clip(),reason=unavailable(c);toggle.classList.toggle('selected',enabled);toggle.setAttribute('aria-pressed',String(enabled));toggle.title=enabled?(reason||'Drag to move; corner to scale; circle to rotate. Shift constrains or snaps. Escape cancels.'):'Show transform handles for the selected static layer';
    if(drag){if(contextChanged())cancel();return;}
    svg.replaceChildren();svg.hidden=!enabled||!!reason;if(svg.hidden)return;const g=geometry(c);if(!g)return;const p=state.project;svg.setAttribute('viewBox',`0 0 ${p.canvas.width} ${p.canvas.height}`);svg.setAttribute('preserveAspectRatio','none');
    element('polygon',{points:g.corners.map(q=>`${q.x},${q.y}`).join(' '),fill:'transparent',stroke:'#e8c564','stroke-width':1.5/g.ratio,'data-viewer-action':'move',class:'viewer-move'});
    element('line',{x1:g.mid.x,y1:g.mid.y,x2:g.rotationHandle.x,y2:g.rotationHandle.y,stroke:'#e8c564','stroke-width':1/g.ratio});
    g.corners.forEach((q,i)=>element('rect',{x:q.x-5/g.ratio,y:q.y-5/g.ratio,width:10/g.ratio,height:10/g.ratio,fill:'#171717',stroke:'#e8c564','stroke-width':1.5/g.ratio,'data-viewer-action':'scale','data-corner':i,class:'viewer-scale'}));
    element('circle',{cx:g.rotationHandle.x,cy:g.rotationHandle.y,r:6/g.ratio,fill:'#171717',stroke:'#e8c564','stroke-width':1.5/g.ratio,'data-viewer-action':'rotate',class:'viewer-rotate'});
  }
  function pointer(e){const r=canvas.getBoundingClientRect(),p=state.project;return{x:(e.clientX-r.left)*p.canvas.width/r.width,y:(e.clientY-r.top)*p.canvas.height/r.height}}
  svg.addEventListener('pointerdown',e=>{const handle=e.target.closest('[data-viewer-action]'),c=clip();if(!handle||unavailable(c))return;const g=geometry(c);if(!g)return;e.preventDefault();e.stopPropagation();window.emePlayback?.pause();const pt=pointer(e);revision=state.project.revision;drag={id:c.id,kind:handle.dataset.viewerAction,start:pt,base:g.t,center:g.center,ratio:g.ratio,pointerId:e.pointerId,width:canvas.clientWidth,height:canvas.clientHeight,viewportWidth:window.innerWidth,viewportHeight:window.innerHeight,canvasLeft:canvas.getBoundingClientRect().left,canvasTop:canvas.getBoundingClientRect().top};draft={id:c.id,transform:{...g.t}};svg.setPointerCapture(e.pointerId)});
  function contextChanged(){return !drag||state.project.revision!==revision||selection!==drag.id||!!unavailable(clip())||canvas.clientWidth!==drag.width||canvas.clientHeight!==drag.height||window.innerWidth!==drag.viewportWidth||window.innerHeight!==drag.viewportHeight||canvas.getBoundingClientRect().left!==drag.canvasLeft||canvas.getBoundingClientRect().top!==drag.canvasTop;}
  svg.addEventListener('pointermove',e=>{if(!drag)return;if(contextChanged()){cancel();return}const pt=pointer(e),d=drag,t={...d.base};if(d.kind==='move'){let dx=pt.x-d.start.x,dy=pt.y-d.start.y;if(e.shiftKey){if(Math.abs(dx)>Math.abs(dy))dy=0;else dx=0}t.x=Math.round(d.base.x+dx);t.y=Math.round(d.base.y+dy);if(!e.altKey){if(Math.abs(t.x)<4/d.ratio)t.x=0;if(Math.abs(t.y)<4/d.ratio)t.y=0}}
    else if(d.kind==='scale'){const initial=Math.hypot(d.start.x-d.center.x,d.start.y-d.center.y),next=Math.hypot(pt.x-d.center.x,pt.y-d.center.y);if(initial<1)return;const factor=Math.max(Math.max(.05/d.base.scaleX,.05/d.base.scaleY),Math.min(Math.min(4/d.base.scaleX,4/d.base.scaleY),next/initial));t.scaleX=Math.round(d.base.scaleX*factor*10000)/10000;t.scaleY=Math.round(d.base.scaleY*factor*10000)/10000}
    else {const a=Math.atan2(d.start.y-d.center.y,d.start.x-d.center.x),b=Math.atan2(pt.y-d.center.y,pt.x-d.center.x);t.rotation=d.base.rotation+(b-a)*180/Math.PI;t.rotation=((t.rotation+180)%360+360)%360-180;if(e.shiftKey)t.rotation=Math.round(t.rotation/15)*15;t.rotation=Math.round(t.rotation*10)/10}
    const limit=4*Math.max(state.project.canvas.width,state.project.canvas.height);t.x=Math.max(-limit,Math.min(limit,t.x));t.y=Math.max(-limit,Math.min(limit,t.y));draft.transform=t;window.emeCompositor.render();
    // Move the handles along with the temporary preview without restarting capture.
    const saved=drag;drag=null;render();drag=saved;
  });
  svg.addEventListener('pointerup',async e=>{if(!drag)return;if(contextChanged()){cancel();return;}const d=drag,transform={},next=draft.transform;for(const k of ['x','y','scaleX','scaleY','rotation'])if(next[k]!==d.base[k])transform[k]=next[k];drag=null;if(svg.hasPointerCapture(e.pointerId))svg.releasePointerCapture(e.pointerId);try{if(Object.keys(transform).length&&state.project.revision===revision)await window.emeEditor.edit({action:'properties',clipId:d.id,transform})}finally{draft=null;window.emeCompositor.render();render()}});
  function cancel(){const d=drag;drag=null;draft=null;if(d&&svg.hasPointerCapture(d.pointerId))svg.releasePointerCapture(d.pointerId);window.emeCompositor?.render();render()}
  svg.addEventListener('pointercancel',cancel);document.addEventListener('keydown',e=>{if(e.key==='Escape'&&drag){e.preventDefault();e.stopImmediatePropagation();cancel()}},true);
  toggle.onclick=()=>{const next=!enabled;if(next)window.emeMaskControls?.disable();enabled=next;window.emePlayback?.pause();render();if(enabled&&unavailable(clip()))toast(unavailable(clip()))};
  window.addEventListener('resize',()=>{if(drag)cancel();else render()});
  window.emeViewerControls={render,disable:()=>{enabled=false;if(drag)cancel();else render()},value:(c,key,fallback)=>draft?.id===c.id&&Object.hasOwn(draft.transform,key)?draft.transform[key]:fallback,isDragging:()=>!!drag};
})();
