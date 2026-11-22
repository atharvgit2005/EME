/* Persistent source-preview layers. Masks and animation use the engine math. */
(() => {
 const nodes=new Map(),groups=new Map(),masks=new Map();let host;
 function maskURL(mask,w,h){const key=JSON.stringify([mask,w,h]);if(masks.has(key))return masks.get(key);const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;const ctx=canvas.getContext('2d');ctx.putImageData(new ImageData(window.emeLayerMask.rasterizeMask(mask,w,h),w,h),0,0);const url=canvas.toDataURL();if(masks.size>24)masks.clear();masks.set(key,url);return url;}
 function stop(){for(const {media} of nodes.values())if(media?.tagName==='VIDEO')media.pause();}
 function render(){
  if(!state)return;
  if(!host){host=document.createElement('div');host.id='source-compositor';host.style.cssText='position:absolute;inset:0;overflow:hidden;pointer-events:none';document.getElementById('canvas').appendChild(host);}
  host.hidden=mode!=='source';if(host.hidden){stop();window.emeViewerControls?.render();window.emeMaskControls?.render();return;}
  document.getElementById('video-viewport').style.visibility='hidden';
  const p=state.project,ratio=document.getElementById('canvas').clientWidth/p.canvas.width;
  host.style.background=p.canvas.backgroundColor||'#000000';
  const visible=p.clips.filter(c=>c.type!=='audio'&&!p.tracks.find(t=>t.id===c.trackId)?.muted&&cursor*120000>=c.startTick&&cursor*120000<c.startTick+c.durationTicks)
    .sort((a,b)=>p.tracks.find(t=>t.id===a.trackId).zIndex-p.tracks.find(t=>t.id===b.trackId).zIndex||a.startTick-b.startTick||a.id.localeCompare(b.id));
  const active=new Set(visible.map(c=>c.id));
  for(const [id,node] of nodes)if(!active.has(id)){node.wrapper.remove();if(node.media?.tagName==='VIDEO')node.media.pause();nodes.delete(id);}
  const membership=new Map((p.layerGroups||[]).flatMap(g=>g.clipIds.map(id=>[id,g]))),activeGroups=new Set(visible.map(c=>membership.get(c.id)?.id).filter(Boolean)),mountedGroups=new Set();
  for(const[id,node]of groups)if(!activeGroups.has(id)){node.wrapper.remove();groups.delete(id);}
  for(const c of visible){
   let node=nodes.get(c.id);const asset=p.assets.find(a=>a.id===(c.source?.assetId||c.assetId));
   const kind=c.type==='video'?'video':c.type==='graphic'||c.type==='text'?'image':'text';
   if(node&&node.kind!==kind){node.wrapper.remove();nodes.delete(c.id);node=null;}
   if(!node){const wrapper=document.createElement('div'),inner=document.createElement('div');wrapper.dataset.visualLayer=c.id;wrapper.style.cssText='position:absolute;inset:0;transform-origin:50% 50%';inner.style.cssText='position:absolute;inset:0;overflow:hidden';wrapper.appendChild(inner);node={wrapper,inner,kind};
    if(kind==='video'){const v=document.createElement('video');v.muted=true;v.playsInline=true;v.preload='auto';v.style.cssText='position:absolute;inset:0;width:100%;height:100%;object-fit:contain';inner.appendChild(v);node.media=v;v.onloadedmetadata=()=>render();}
    else if(kind==='image'){const img=document.createElement('img');img.style.cssText='position:absolute;inset:0;width:100%;height:100%;object-fit:fill';inner.appendChild(img);node.media=img;}
    else {const label=document.createElement('div');label.className='text-overlay';label.style.left='50%';label.style.top='50%';inner.appendChild(label);node.label=label;}
    nodes.set(c.id,node);
   }
   const group=membership.get(c.id);
   if(group){let parent=groups.get(group.id);if(!parent){const wrapper=document.createElement('div'),inner=document.createElement('div');wrapper.dataset.layerGroup=group.id;wrapper.style.cssText='position:absolute;inset:0;transform-origin:50% 50%';inner.style.cssText='position:absolute;inset:0;overflow:hidden';wrapper.appendChild(inner);parent={wrapper,inner};groups.set(group.id,parent);}
    const gt=window.emeLayerGroups.normalizeTransform(group.transform);parent.wrapper.style.transform=`translate(${gt.x*ratio}px,${gt.y*ratio}px) rotate(${gt.rotation}deg) scale(${gt.scaleX},${gt.scaleY})`;parent.wrapper.style.opacity=gt.opacity;
    if(!mountedGroups.has(group.id)){host.appendChild(parent.wrapper);mountedGroups.add(group.id);}parent.inner.appendChild(node.wrapper);
   }else host.appendChild(node.wrapper); // Stable paint order, including after undo.
   const t=c.transform||{},value=(key,fallback)=>window.emeViewerControls?.value(c,key,window.emeAnimationValue(c,'transform.'+key,t[key]??fallback))??window.emeAnimationValue(c,'transform.'+key,t[key]??fallback);
   node.wrapper.style.transform=`translate(${value('x',0)*ratio}px,${value('y',0)*ratio}px) rotate(${value('rotation',0)}deg) scale(${value('scaleX',1)*value('scale',1)},${value('scaleY',1)*value('scale',1)})`;
   const frameTicks=120000*p.timebase.fps.denominator/p.timebase.fps.numerator,atTick=Math.round(Math.floor(cursor*120000/frameTicks+1e-7)*frameTicks);
   node.wrapper.style.opacity=value('opacity',1)*(window.emeTransitions?.opacityAt(p,c,atTick)??1);
   const committedMask=c.properties?.layer_mask?window.emeLayerMask.evaluateMask(c.properties.layer_mask,p.animations||[],c.id,atTick-c.startTick):null;
   const mask=window.emeMaskControls?.value(c,committedMask)??committedMask;
   const maskWidth=Math.max(1,Math.min(p.canvas.width,Math.round(document.getElementById('canvas').clientWidth*(window.devicePixelRatio||1)))),maskHeight=Math.max(1,Math.round(maskWidth*p.canvas.height/p.canvas.width));
   node.inner.style.maskImage=mask?`url("${maskURL(mask,maskWidth,maskHeight)}")`:'none';
   node.inner.style.maskSize='100% 100%';node.inner.style.maskRepeat='no-repeat';
   const filter=(c.effects||[]).map(e=>e.type==='brightness'?`brightness(${e.parameters?.factor??1})`:e.type==='contrast'?`contrast(${e.parameters?.factor??1})`:e.type==='invert'?'invert(1)':e.type==='blur'?`blur(${(e.parameters?.radius??1)*ratio}px)`:'').join(' ');node.inner.style.filter=filter;
   if(kind==='video'){
    const v=node.media,url='/api/color-media/'+encodeURIComponent(c.source.assetId)+(c.colorGrade?.enabled?'?clipId='+encodeURIComponent(c.id)+'&revision='+p.revision:'');if(v.getAttribute('src')!==url)v.src=url;
    const frame=p.timebase.fps.denominator/p.timebase.fps.numerator;
    const at=Math.floor(cursor/frame+1e-7)*frame,desired=(c.source.trimInTick||0)/120000+at-c.startTick/120000;
    // Chromium seeks on a microsecond clock. Exact rational frame boundaries
    // (e.g. 11/30 s) can round below the frame's PTS and display its predecessor.
    // Seek just inside the intended frame; keep the canonical time for crops.
    const seekTime=Math.max(0,desired+Math.min(.00001,frame/100));
    const playing=window.emePlayback?.isRunning();if(v.readyState>0&&Math.abs(v.currentTime-seekTime)>(playing ? .06 : .000001))v.currentTime=seekTime;
    if(playing){if(v.paused)v.play().catch(()=>{});}else v.pause();
    const m=state.media.find(m=>m.id===c.source.assetId),ref=c.properties?.reframing;
    const sfps=ref?.source_frame_range?.fps;
    const sourceFrame=sfps?Math.round(desired*sfps.num/sfps.den):null;
    const crop=ref?.crop_track?.frames?.find(row=>row.frame===sourceFrame)||ref?.crop_rect;
    if(crop&&m){v.style.width=m.width/crop.width*100+'%';v.style.height=m.height/crop.height*100+'%';v.style.left=-crop.x/crop.width*100+'%';v.style.top=-crop.y/crop.height*100+'%';v.style.objectFit='fill';}
    else{v.style.width=v.style.height='100%';v.style.left=v.style.top='0';v.style.objectFit='contain';}
   }else if(kind==='image'){
    const url=c.properties?.subject_safe?.previewId?'/api/title-glyph/'+encodeURIComponent(c.properties.subject_safe.previewId):c.type==='text'?'/api/clip-glyph/'+encodeURIComponent(c.id)+'?revision='+p.revision+(c.properties?.curved_typography?.animation?.type&&c.properties.curved_typography.animation.type!=='none'?'&frame='+Math.max(0,Math.floor((cursor-c.startTick/120000)*p.timebase.fps.numerator/p.timebase.fps.denominator+1e-7)):''):asset?.metadata?.design?'/api/design/graphic/'+encodeURIComponent(asset.id):'/api/visual-asset/'+encodeURIComponent(asset?.id||'');
    if(node.media.getAttribute('src')!==url)node.media.src=url;node.media.alt=c.typography?.text||'Visual layer';
   }else{const typo=c.typography||{};node.label.textContent=typo.text||'';node.label.style.fontSize=(typo.fontSize||48)*ratio+'px';node.label.style.color=/^#[a-f0-9]{6}$/i.test(typo.color)?typo.color:'#fff';node.label.style.textAlign=typo.textAlign||'center';node.label.style.background=c.properties?.text_backing?'#151515':'transparent';}
  }
  window.emeViewerControls?.render();window.emeMaskControls?.render();
 }
 window.addEventListener('pagehide',stop);window.emeCompositor={render,stop};
})();
