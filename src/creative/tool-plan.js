// A small executable interface for the editing LLM. No brief parsing, model
// response repair, expected-answer lookup, or changes to the model's decision.
const {OperationExecutor:E}=require('../engine/operations');
const {resolveSourceRange}=require('./portrait-edit');
const {summary}=require('../portrait/context');
const {BACKENDS}=require('../renderers/native-capabilities');
const curves=require('../engine/animation-curves');
const audioEnvelopes=require('../engine/audio-envelope');
const layerMasks=require('../engine/layer-mask');
const ANIMATION_PROPERTIES=Object.freeze([...layerMasks.ANIMATION_PROPERTIES,'transform.x','transform.y','transform.scale','transform.scaleX','transform.scaleY','transform.opacity','transform.rotation']);
const ANIMATION_EASINGS=Object.freeze(['linear','hold','easeIn','easeOut','easeInOut','power2.out','power3.out','spring']);
const fail=code=>{throw Error(code);};
function keys(o,allowed){if(!o||typeof o!=='object'||Array.isArray(o)||Object.keys(o).length!==allowed.length||allowed.some(k=>!(k in o)))fail('INVALID_FIELDS');}
function protect(p,c){if(!c)fail('MISSING_LAYER');if(c.metadata?.protected||c.metadata?.editable===false||p.tracks.find(t=>t.id===c.trackId)?.locked)fail('PROTECTED_LAYER');}
function apply(p,op){const r=E.execute(p,op);if(!r.success)fail(r.error);return r.project;}
// Model-facing animation uses canonical property names and clip-local ticks.
// Do not silently sort, snap, clamp or reinterpret a generated edit.
function animation(p,op){
 const params=op.params;
 keys(params,op.type==='animate_property'?['clipId','property','keyframes']:op.type==='remove_animation'?['clipId','property']:['clipId','property','offsetTick','value','easing',...(Object.hasOwn(params,'easingDomain')?['easingDomain']:[])]);
 const clip=p.clips.find(c=>c.id===params.clipId);protect(p,clip);
 if(!['text','graphic','video'].includes(clip.type))fail('VISUAL_ANIMATION_ONLY');
 if(!ANIMATION_PROPERTIES.includes(params.property))fail('UNSUPPORTED_ANIMATION_PROPERTY');
 if(clip.properties?.subject_safe||clip.properties?.face_safe?.required||
    (clip.type!=='text'&&p.clips.some(c=>c.properties?.subject_safe||c.properties?.face_safe?.required)))fail('REVALIDATE_SAFE_LAYOUT_REQUIRED');
 if(layerMasks.isAnimatedProperty(params.property)&&!clip.properties?.layer_mask)fail('MASK_NOT_FOUND');
 if(op.type==='remove_animation')return apply(p,op);
 const fps=p.timebase.fps,frame=120000*fps.denominator/fps.numerator;
 if(!Number.isSafeInteger(frame)||frame<=0)fail('INVALID_TIMING');
 const kfs=op.type==='animate_property'?params.keyframes:[{offsetTick:params.offsetTick,value:params.value,easing:params.easing,...(params.easingDomain?{easingDomain:params.easingDomain}:{})}];
 if(!Array.isArray(kfs)||!kfs.length||(op.type==='animate_property'&&kfs.length<2))fail('INVALID_KEYFRAMES');
 for(let i=0;i<kfs.length;i++){
  const kf=kfs[i];keys(kf,['offsetTick','value','easing',...(Object.hasOwn(kf,'easingDomain')?['easingDomain']:[])]);
  if(!Number.isSafeInteger(kf.offsetTick)||kf.offsetTick<0||kf.offsetTick>clip.durationTicks||kf.offsetTick%frame)fail('INVALID_KEYFRAME_TIME');
  if(i&&kf.offsetTick<=kfs[i-1].offsetTick)fail('KEYFRAME_ORDER');
  if(typeof kf.value!=='number'||!Number.isFinite(kf.value))fail('INVALID_KEYFRAME_VALUE');
  if(params.property==='transform.opacity'&&(kf.value<0||kf.value>1))fail('INVALID_KEYFRAME_VALUE');
  if(params.property.startsWith('transform.scale')&&kf.value<=0)fail('INVALID_KEYFRAME_VALUE');
  if(!curves.validateEasing(kf.easing))fail('UNSUPPORTED_EASING');
  curves.validateKeyframes([kf],clip.durationTicks);
 }
 if(layerMasks.isAnimatedProperty(params.property))layerMasks.validateAnimation(clip.properties.layer_mask,params.property,kfs,clip.durationTicks);
 return apply(p,op);
}
function captionProjection(p,clipId){
 const c=p.clips.find(c=>c.id===clipId&&c.type==='video');if(!c)fail('VIDEO_NOT_FOUND');
 const a=p.assets.find(a=>a.id===c.source.assetId),t=a.metadata?.transcript;
 if(!t||t.sourceSha256!==a.sha256)return {status:'missing',complete:[],partial:[]};
 const frame=120000*p.timebase.fps.denominator/p.timebase.fps.numerator;if(!Number.isSafeInteger(frame))fail('INVALID_TIMING');
 const complete=[],partial=[];const lo=c.source.trimInTick||0,hi=c.source.trimOutTick??lo+c.durationTicks;
 if(!Array.isArray(t.cues)||new Set(t.cues.map(q=>q.id)).size!==t.cues.length)fail('INVALID_TRANSCRIPT');
 for(const q of t.cues){
  if(!q.id||!q.text||!Number.isSafeInteger(q.startTick)||!Number.isSafeInteger(q.endTick)||q.startTick<0||q.endTick<=q.startTick)fail('INVALID_TRANSCRIPT');
  if(q.startTick>=lo&&q.endTick<=hi){const start=c.startTick+Math.round((q.startTick-lo)/frame)*frame,end=c.startTick+Math.round((q.endTick-lo)/frame)*frame;if(end>start)complete.push({id:q.id,text:q.text,startTick:start,endTick:end});}
  else if(q.startTick<hi&&q.endTick>lo)partial.push(q.id);
 }
 return {status:t.status,wordAlignmentVerified:t.wordAlignmentVerified===true,complete,partial};
}
function wrap(text,width=26){const words=text.replace(/\s+/g,' ').trim().split(' '),lines=[''];for(const w of words){if(lines.at(-1)&&(lines.at(-1)+' '+w).length>width)lines.push(w);else lines[lines.length-1]+=(lines.at(-1)?' ':'')+w;}if(lines.length>3)fail('CAPTION_TOO_LONG');return lines.join('\n');}
function captionPlacement(p,clipId,cues,style){
 if(!style.avoidFace)return {y:style.y,mode:'project_style'};
 const clip=p.clips.find(c=>c.id===clipId),a=p.assets.find(a=>a.id===clip.source.assetId),e=a.metadata.portraitEvidence;
 if(!e||e.sourceSha256!==a.sha256)fail('CAPTION_FACE_EVIDENCE_REQUIRED');
 const ref=clip.properties.reframing,rows=new Map(Object.values(e.subjects).flat().map(r=>[r.frame,r])),track=new Map((ref.crop_track?.frames||[]).map(r=>[r.frame,r]));
 const sfps=e.fps.num/e.fps.den,ofps=p.timebase.fps.numerator/p.timebase.fps.denominator,top=style.safeTop??24,bottom=style.safeBottom??416;
 const half=Math.ceil(Math.max(...cues.map(q=>wrap(q.text).split('\n').length))*style.fontSize*1.3/2)+4;
 let minHead=Infinity,maxFace=-Infinity,measured=0,conservative=0;
 for(const cue of cues)for(let t=cue.startTick;t<cue.endTick;t+=120000/ofps){
  const frame=Math.round((clip.source.trimInTick+t-clip.startTick)*sfps/120000),row=rows.get(frame),crop=track.get(frame)||ref.crop_rect;
  if(!row||!crop)fail('CAPTION_FACE_EVIDENCE_REQUIRED');
  const bounds=row.faceBounds||row.face?.bounds;
  const lower=bounds?.bottom??row.shoulderY,upper=bounds?.top??row.headTop;
  minHead=Math.min(minHead,(upper-crop.y)/crop.height*p.canvas.height);maxFace=Math.max(maxFace,(lower-crop.y)/crop.height*p.canvas.height);
  if(bounds)measured++;else conservative++;
 }
 const preferred=p.canvas.height/2+style.y,below=Math.max(preferred,maxFace+10+half,top+half);
 let center=below;
 if(center+half>bottom){center=Math.min(preferred,minHead-10-half,bottom-half);if(center-half<top)fail('CAPTION_NO_FACE_SAFE_SPACE');}
 return {y:Math.round(center-p.canvas.height/2),mode:'measured_face_avoidance',faceBottom:maxFace,faceTop:minHead,textHalfHeight:half,safeTop:top,safeBottom:bottom,measuredFrames:measured,conservativeBodyFrames:conservative};
}
function captions(p,params){
 keys(params,['clipId','cueIds','styleId']);if(!Array.isArray(params.cueIds)||!params.cueIds.length||new Set(params.cueIds).size!==params.cueIds.length)fail('INVALID_CUE_IDS');
 const style=p.metadata?.captionStyles?.[params.styleId];if(!style)fail('UNKNOWN_CAPTION_STYLE');const projection=captionProjection(p,params.clipId);
 if(!['source_subtitles','machine_consensus_phrase','human_verified'].includes(projection.status))fail('MISSING_TRANSCRIPT');
 const cues=params.cueIds.map(id=>{const q=projection.complete.find(q=>q.id===id);if(!q)fail(projection.partial.includes(id)?'PARTIAL_PHRASE':'UNKNOWN_CUE');return q;}).sort((a,b)=>a.startTick-b.startTick);
 if(cues.some((q,i)=>i&&q.startTick<cues[i-1].endTick))fail('OVERLAPPING_CUES');
 let placement;
 const minimum=style.minFontSize??style.fontSize;
 if(!Number.isFinite(style.fontSize)||!Number.isFinite(minimum)||minimum<12||minimum>style.fontSize)fail('INVALID_CAPTION_FONT');
 for(let fontSize=style.fontSize;fontSize>=minimum;fontSize--){
  try{placement={...captionPlacement(p,params.clipId,cues,{...style,fontSize}),fontSize};break;}
  catch(e){if(e.message!=='CAPTION_NO_FACE_SAFE_SPACE'||fontSize===minimum)throw e;}
 }
 const old=p.clips.filter(c=>c.metadata?.captionSourceClipId===params.clipId);for(const c of old)protect(p,c);
 for(const c of old)p=apply(p,{type:'delete_clip',params:{clipId:c.id}});
 const track='captions-'+params.clipId;
 if(!p.tracks.some(t=>t.id===track))p=apply(p,{type:'add_track',params:{id:track,name:'Source captions',kind:'visual',zIndex:20}});
 for(const q of cues){const id=track+'-'+q.id;if(p.clips.some(c=>c.id===id))fail('DUPLICATE_CLIP_ID');p=apply(p,{type:'insert_clip',params:{id,trackId:track,type:'text',startTick:q.startTick,durationTicks:q.endTick-q.startTick,typography:{text:wrap(q.text),fontSize:placement.fontSize,color:style.color,textAlign:'center'},transform:{x:0,y:placement.y},metadata:{captionSourceClipId:params.clipId,cueId:q.id,styleId:params.styleId,precision:'phrase_draft',placement}}});}
 return p;
}
function sequence(p,params){
 keys(params,['items']);if(!Array.isArray(params.items)||!params.items.length||params.items.length>8)fail('INVALID_SEQUENCE');
 const ids=params.items.map(x=>x.clipId);if(ids.some(x=>typeof x!=='string'||!x)||new Set(ids).size!==ids.length)fail('DUPLICATE_CLIP_ID');
 const old=p.clips.filter(c=>c.type==='video'),remove=new Set(old.flatMap(c=>[c.id,...(c.metadata?.linkedAudioClipIds||p.clips.filter(x=>x.id==='audio-'+c.id).map(x=>x.id))]));
 if(p.clips.some(c=>c.metadata?.captionSourceClipId))fail('EXISTING_CAPTIONS_REQUIRE_REPLAN');
 for(const c of p.clips.filter(c=>remove.has(c.id)))protect(p,c);
 for(const id of ids)if(p.clips.some(c=>!remove.has(c.id)&&c.id===id))fail('DUPLICATE_CLIP_ID');
 const prepared=params.items.map(item=>{keys(item,['clipId','assetId','sourceRange']);if(!item.sourceRange||item.sourceRange.unit==='keep')fail('EXPLICIT_SOURCE_RANGE_REQUIRED');const a=p.assets.find(a=>a.id===item.assetId&&a.type==='video');if(!a?.metadata?.portraitEvidence)fail('BOUND_SOURCE_EVIDENCE_REQUIRED');const e=a.metadata.portraitEvidence;if(e.sourceSha256!==a.sha256)fail('SOURCE_BINDING');const r=resolveSourceRange(item.sourceRange,e,{});const dt=r.trimOutTick-r.trimInTick;if(dt*p.timebase.fps.numerator%(120000*p.timebase.fps.denominator))fail('INVALID_TIMING');if(e.fps.num*p.timebase.fps.denominator%(e.fps.den*p.timebase.fps.numerator))fail('INVALID_TIMING');return {item,a,e,r,dt};});
 const total=prepared.reduce((s,x)=>s+x.dt,0);if(p.clips.some(c=>!remove.has(c.id)&&c.startTick+c.durationTicks>total))fail('DURATION_WOULD_TRIM_OTHER_LAYERS');
 for(const id of remove)p=apply(p,{type:'delete_clip',params:{clipId:id}});
 p=apply(p,{type:'set_project_duration',params:{durationTicks:total}});
 if(!p.tracks.some(t=>t.id==='footage'))p=apply(p,{type:'add_track',params:{id:'footage',kind:'visual',zIndex:0}});
 if(!p.tracks.some(t=>t.id==='dialogue'))p=apply(p,{type:'add_track',params:{id:'dialogue',kind:'audio',zIndex:0}});
 let at=0;
 for(const {item,a,e,r,dt} of prepared){
  const audio=a.metadata.linkedAudioAssetId,aid='audio-'+item.clipId;const previous=old.find(c=>c.source.assetId===item.assetId);
  if(!previous?.properties?.reframing?.crop_rect)fail('EXISTING_CROP_REQUIRED');
  if(previous.properties.reframing.crop_track)fail('TRACKING_SEQUENCE_REQUIRES_REPLAN');
  const crop=previous.properties.reframing.crop_rect;
  p=apply(p,{type:'insert_clip',params:{id:item.clipId,trackId:'footage',type:'video',startTick:at,durationTicks:dt,source:{assetId:a.id,trimInTick:r.trimInTick,trimOutTick:r.trimOutTick},properties:{reframing:{crop_rect:crop,source_frame_range:{start:r.start,end:r.end,fps:e.fps,source_sha256:a.sha256}}},metadata:{linkedAudioClipIds:audio?[aid]:[]}}});
  if(audio){if(p.clips.some(c=>c.id===aid))fail('DUPLICATE_CLIP_ID');p=apply(p,{type:'insert_clip',params:{id:aid,trackId:'dialogue',type:'audio',startTick:at,durationTicks:dt,source:{assetId:audio,trimInTick:r.trimInTick,trimOutTick:r.trimOutTick},audio:{volume:1}}});}at+=dt;
 }
 return p;
}
function validatePlan(plan){
 keys(plan,['schema_version','project_id','base_revision','decision','operations','reason']);
 if(plan.schema_version!=='eme.tool-plan.v1'||typeof plan.project_id!=='string'||!Number.isSafeInteger(plan.base_revision)||plan.base_revision<0||!['edit','preserve','needs_input','requires_tool'].includes(plan.decision)||!Array.isArray(plan.operations))fail('INVALID_PLAN');
 if(plan.decision==='edit'?!plan.operations.length||plan.operations.length>12||plan.reason!==null:plan.operations.length||typeof plan.reason!=='string'||!plan.reason)fail('DECISION_OPERATIONS_MISMATCH');
 return plan;
}
function executeToolPlan(project,plan){
 try{
  validatePlan(plan);if(plan.project_id!==project.id||plan.base_revision!==project.revision)fail('STALE_PROJECT');
  if(plan.decision!=='edit')return {success:true,decision:plan.decision,project,executed:false};
  let p=structuredClone(project);
  for(const op of plan.operations){keys(op,['type','params']);
   if(op.type==='reframe_portrait'){
    if(op.params.decision!=='edit')fail('NON_EDIT_IN_EDIT_PLAN');
    const old=p.clips.filter(c=>c.metadata?.captionSourceClipId===op.params.clipId),before=p.clips.find(c=>c.id===op.params.clipId);
    p=apply(p,op);const after=p.clips.find(c=>c.id===op.params.clipId);
    if(old.length&&(before.source.trimInTick!==after.source.trimInTick||before.source.trimOutTick!==after.source.trimOutTick)){
     const projection=captionProjection(p,op.params.clipId),styles=new Set(old.map(c=>c.metadata.styleId));
     if(styles.size!==1||old.some(c=>projection.partial.includes(c.metadata.cueId)))fail('CAPTION_REPLAN_REQUIRED');
     for(const c of old)protect(p,c);
     const cueIds=old.map(c=>c.metadata.cueId).filter(id=>projection.complete.some(q=>q.id===id));
     if(cueIds.length)p=captions(p,{clipId:op.params.clipId,cueIds,styleId:[...styles][0]});
     else for(const c of old)p=apply(p,{type:'delete_clip',params:{clipId:c.id}});
    }
   }
   else if(op.type==='caption_from_evidence')p=captions(p,op.params);
   else if(op.type==='sequence_from_sources')p=sequence(p,op.params);
   else if(op.type==='split_clips'){keys(op.params,['clipIds','linked','splitTick','idMap']);p=apply(p,op);}
   else if(['move_clips','delete_clips','duplicate_clips'].includes(op.type)){keys(op.params,['clipIds','linked',...(op.type==='delete_clips'?[]:['deltaTicks']),...(op.type==='duplicate_clips'?['idMap']:[]),...(Object.hasOwn(op.params,'targetTrackId')?['targetTrackId']:[])]);p=apply(p,op);}
   else if(op.type==='set_audio_envelope'){keys(op.params,['clipId','volumeKeyframes']);const c=p.clips.find(c=>c.id===op.params.clipId);protect(p,c);if(c.type!=='audio')fail('AUDIO_CLIP_REQUIRED');audioEnvelopes.validate(op.params.volumeKeyframes,c.durationTicks);p=apply(p,op);}
   else if(op.type==='modify_clip'&&Object.hasOwn(op.params,'audio')){keys(op.params,['clipId','audio']);keys(op.params.audio,['volume']);const c=p.clips.find(c=>c.id===op.params.clipId);protect(p,c);if(c.type!=='audio')fail('AUDIO_CLIP_REQUIRED');const gain=op.params.audio.volume;if(typeof gain!=='number'||!Number.isFinite(gain)||gain<0||gain>2)fail('INVALID_GAIN');p=apply(p,op);}
   else if(['animate_property','update_keyframe','remove_animation'].includes(op.type))p=animation(p,op);
   else if(['set_layer_mask','remove_layer_mask'].includes(op.type)){keys(op.params,op.type==='set_layer_mask'?['clipId','mask']:['clipId']);protect(p,p.clips.find(c=>c.id===op.params.clipId));p=apply(p,op);}
   else if(['apply_color_preset','attach_color_grade','adjust_color_params','remove_color_grade'].includes(op.type)){
    keys(op.params,op.type==='apply_color_preset'?['clipId','presetId']:op.type==='attach_color_grade'?['clipId','grade']:op.type==='adjust_color_params'?['clipId','adjustments']:['clipId']);
    const c=p.clips.find(c=>c.id===op.params.clipId);protect(p,c);if(c.type!=='video')fail('VIDEO_COLOR_ONLY');
    if(p.clips.some(x=>x.properties?.subject_safe||x.properties?.face_safe?.required))fail('REVALIDATE_SAFE_LAYOUT_REQUIRED');
    const actual=op.type==='apply_color_preset'?{type:'attach_color_grade',params:{clipId:c.id,grade:require('../engine/color-presets').createPreset(op.params.presetId,'grade_'+require('crypto').randomUUID())}}:op;
    p=apply(p,actual);const grade=p.clips.find(x=>x.id===c.id).colorGrade;if(grade)require('../renderers/canonical-color-grade').validateSupportedGrade(grade);
   }
   else if(['set_clip_effect','remove_clip_effect'].includes(op.type)){keys(op.params,op.type==='set_clip_effect'?['clipId','effectType','parameters']:['clipId','effectType']);p=apply(p,op);}
   else if(op.type==='create_overlap_transition'){keys(op.params,['clipId','targetClipId','durationTicks','crossfadeAudio']);p=apply(p,op);}
   else if(op.type==='set_transition'){keys(op.params,['clipId','targetClipId','durationTicks']);p=apply(p,op);}
   else if(op.type==='remove_transition'){keys(op.params,['clipId']);p=apply(p,op);}
   else if(op.type==='set_clip_fades'){keys(op.params,['clipId','fadeInTicks','fadeOutTicks']);p=apply(p,op);}
   else if(op.type==='group_layers'){keys(op.params,['groupId','name','clipIds']);if(!Array.isArray(op.params.clipIds))fail('INVALID_LAYER_GROUP');for(const id of op.params.clipIds)protect(p,p.clips.find(c=>c.id===id));p=apply(p,op);}
   else if(op.type==='set_group_transform'){keys(op.params,['groupId','transform']);if(!op.params.transform||typeof op.params.transform!=='object'||Array.isArray(op.params.transform)||!Object.keys(op.params.transform).length||Object.keys(op.params.transform).some(k=>!['x','y','scaleX','scaleY','rotation','opacity'].includes(k)))fail('INVALID_GROUP_TRANSFORM');p=apply(p,op);}
   else if(op.type==='ungroup_layers'){keys(op.params,['groupId']);p=apply(p,op);}
   else if(op.type==='add_track'){keys(op.params,['id','name','kind','zIndex']);p=apply(p,op);}
   else if(op.type==='remove_track'){keys(op.params,['trackId']);p=apply(p,op);}
   else if(op.type==='set_track_state'){const fields=Object.keys(op.params||{});if(!fields.includes('trackId')||fields.length<2||fields.some(k=>!['trackId','name','muted','locked'].includes(k)))fail('INVALID_TRACK_STATE');p=apply(p,op);}
   else if(op.type==='reorder_tracks'){keys(op.params,['trackOrders']);if(!Array.isArray(op.params.trackOrders))fail('INVALID_TRACK_ORDER');for(const order of op.params.trackOrders)keys(order,['trackId','zIndex']);p=apply(p,op);}
   else if(op.type==='delete_clip'){keys(op.params,['clipId']);const c=p.clips.find(c=>c.id===op.params.clipId);protect(p,c);if(c.type!=='text'&&c.type!=='graphic')fail('LAYER_ONLY_DELETE');p=apply(p,op);}
   else if(op.type==='modify_clip'){keys(op.params,['clipId','typography']);keys(op.params.typography,['text']);const c=p.clips.find(c=>c.id===op.params.clipId);protect(p,c);if(c.type!=='text'||c.metadata?.captionSourceClipId)fail('TITLE_ONLY_MODIFY');if(typeof op.params.typography.text!=='string'||!op.params.typography.text)fail('INVALID_TITLE_TEXT');p=apply(p,op);}
   else fail('UNSUPPORTED_TOOL');
  }
  return {success:true,decision:'edit',project:p,executed:true};
 }catch(e){return {success:false,error:e.message,project,executed:false};}
}
function toolContext(p){
 const fps=p.timebase.fps.numerator/p.timebase.fps.denominator;
 return {project_id:p.id,base_revision:p.revision,canvas:p.canvas,output_fps:fps,duration_seconds:p.timebase.durationTicks/120000,
  effect_context:{operations:{set_clip_effect:'{clipId,effectType,parameters}. invert uses {}; brightness/contrast use {factor:0..4}; blur uses {radius:0..64} Gaussian standard deviation in project pixels. Replaces same type at original position, removes duplicate same type, appends only if absent. Other effects remain unchanged.',remove_clip_effect:'{clipId,effectType}. Removes only selected invert/brightness/contrast/blur type.'},semantics:'Ordered sRGB component filters: invert=1-rgb; brightness=rgb*factor; contrast=(rgb-.5)*factor+.5, clamped per stage. Brightness is not linear exposure. Blur uses premultiplied Gaussian with transparent padded bounds before mask and transform.',clips:p.clips.filter(c=>c.type!=='audio').map(c=>({id:c.id,effects:c.effects||[]}))},
  color_context:{presets:require('../engine/color-presets').PRESETS,scope:'Video clip only. Canonical Rec709 grade bridged to managed sRGB. Exposure -6..6 linear EV; warmth/tint -1..1 normalized RGB gains. No external LUTs, skin protection or project grade.',operations:{apply_color_preset:'{clipId,presetId}',attach_color_grade:'{clipId,grade} embedded canonical ColorGrade',adjust_color_params:'{clipId,adjustments} requires attached grade',remove_color_grade:'{clipId}'},clips:p.clips.filter(c=>c.type==='video').map(c=>({id:c.id,colorGrade:c.colorGrade||null}))},
  transition_context:{dissolves:p.clips.flatMap(c=>(c.effects||[]).filter(e=>e.type==='transition'&&e.parameters?.transitionType==='cross_dissolve').map(e=>({clipId:c.id,...e.parameters}))),fades:p.clips.filter(c=>c.properties?.opacity_fades).map(c=>({clipId:c.id,...c.properties.opacity_fades})),operations:{create_overlap_transition:'{clipId,targetClipId,durationTicks,crossfadeAudio:boolean}. Final adjacent video pair only: incoming and linked audio/captions move earlier by overlap, source windows stay unchanged, dedicated tracks avoid collisions. Existing audio gain envelopes are multiplied by fades when true; empty trailing timeline shortens.',set_transition:'{clipId,targetClipId,durationTicks}. Cross dissolve requires exact existing timeline overlap, incoming above outgoing on distinct tracks, full-frame opaque video pair; never invent source handles.',remove_transition:'{clipId}. Remove outgoing dissolve before changing its overlap.',set_clip_fades:'{clipId,fadeInTicks,fadeOutTicks}. Frame-aligned durations within clip; linear edge opacity multiplied with existing opacity. Both zero removes fades. Trim/split preserves the original fade clock in properties.opacity_fades.domain; this operation replaces inherited timing with fresh clip-edge fades.'}},
  selection_context:{operations:{split_clips:'{clipIds,linked,splitTick,idMap}. Atomic AV split; supply one unique right-hand ID per linked clip. Right audio links and whole caption cue source bindings are remapped. A cut crossing a source-caption phrase requires replanning; text and cue timing are never invented.',move_clips:'{clipIds,linked,deltaTicks,targetTrackId?}. Atomic relative movement; only a single primary selection may change track. Linked audio, source captions and whole groups move together.',delete_clips:'{clipIds,linked}. Atomic deletion includes source captions and entire groups; protected/locked dependencies reject all changes.',duplicate_clips:'{clipIds,linked,deltaTicks,idMap}. Provide a unique new ID for every resolved dependency. Groups and scene-bound or curved typography require replanning and cannot be duplicated. Source windows/envelopes/channels are preserved.'},dependencies:'Source audio links and captionSourceClipId are dependencies; all members of a selected layer group participate. No partial transition edits.'},
  audio_context:{gain_semantics:'Clip audio.volume (0–2) multiplies the linear volumeEnvelope (0–2). Envelope offsets are clip-local integer ticks; endpoint values hold. Timeline audition is pre-master; native delivery applies the declared loudness/headroom profile.',operations:{set_audio_envelope:'{clipId,volumeKeyframes:[{offsetTick,volume},...]}. Strictly increasing times inside clip duration; [] clears envelope.',modify_clip:'{clipId,audio:{volume}} changes only an audio clip base gain.'},clips:p.clips.filter(c=>c.type==='audio').map(c=>({id:c.id,startTick:c.startTick,durationTicks:c.durationTicks,source:c.source,audio:c.audio||{volume:1},protected:!!c.metadata?.protected,editable:c.metadata?.editable!==false,track_locked:!!p.tracks.find(t=>t.id===c.trackId)?.locked}))},
  group_context:{groups:p.layerGroups||[],operations:{group_layers:'{groupId,name,clipIds}. At least two contiguous visual clips, single-level disjoint groups. Children composite on a transparent project-sized surface; parent transform applies to combined result.',set_group_transform:'{groupId,transform:{x?,y?,scaleX?,scaleY?,rotation?,opacity?}}. Static parent transform around canvas center. Opacity applies once to the group, preserving overlap.',ungroup_layers:'{groupId}. Requires identity transform; reset group transform before ungrouping. Group members cannot be deleted until ungrouped.'}},
  layer_context:{tracks:p.tracks.map(t=>({id:t.id,name:t.name,kind:t.kind,zIndex:t.zIndex,locked:!!t.locked,muted:!!t.muted})),masks:p.clips.filter(c=>c.properties?.layer_mask).map(c=>({clipId:c.id,mask:c.properties.layer_mask})),operations:{add_track:'{id,name,kind:visual|audio,zIndex}. Use a distinct track id; visual stacking indices must be unique.',remove_track:'{trackId}. Only empty, unlocked tracks can be removed.',set_track_state:'{trackId,name?,muted?,locked?}. At least one change; name 1–100 characters. Protected appearance and retained scene proofs remain guarded.',set_layer_mask:'{clipId,mask:{shape:rectangle|ellipse|path,cx,cy,width,height,feather,invert,points?}}. For path only, points is 3..32 knots {x,y,in:{x,y},out:{x,y}}: anchors 0..1 and controls -2..3 within the normalized mask box. Closed cubic from each out handle to the next in handle, even-odd fill. Box center/size use local canvas coordinates before transforms; feather is a fraction of the shorter canvas dimension; transparency reveals lower tracks. Path vertices/topology are static; animate the box/feather through existing mask channels. Never supply points for rectangle/ellipse.',remove_layer_mask:'{clipId}',reorder_tracks:'{trackOrders:[{trackId,zIndex},...]}. Reorders entire tracks; unique nonnegative integers, preserve locks/protected layers.'}},
  assets:p.assets.filter(a=>a.type==='video').map(a=>({id:a.id,sha256:a.sha256,analysis:summary(a.metadata?.portraitEvidence),original_frames_available:!!a.metadata?.portraitEvidence?.normalization,transcript:a.metadata?.transcript?{status:a.metadata.transcript.status,source_bound:a.metadata.transcript.sourceSha256===a.sha256,wordAlignmentVerified:a.metadata.transcript.wordAlignmentVerified,cues:a.metadata.transcript.cues.map(q=>({id:q.id,text:q.text,source_start_seconds:q.startTick/120000,source_end_seconds:q.endTick/120000}))}:null})),
  clips:p.clips.filter(c=>c.type==='video').map(c=>({id:c.id,asset_id:c.source.assetId,source_in_seconds:c.source.trimInTick/120000,source_out_seconds:c.source.trimOutTick/120000,timeline_start_seconds:c.startTick/120000,protected:!!c.metadata?.protected,editable:c.metadata?.editable!==false,track_locked:!!p.tracks.find(t=>t.id===c.trackId)?.locked,linked_audio_protected:p.clips.some(x=>c.metadata?.linkedAudioClipIds?.includes(x.id)&&(x.metadata?.protected||x.metadata?.editable===false||p.tracks.find(t=>t.id===x.trackId)?.locked)),existing_crop:c.properties?.reframing?.crop_rect,has_moving_crop:!!c.properties?.reframing?.crop_track,caption_evidence:captionProjection(p,c.id)})),
  layers:p.clips.filter(c=>c.type==='text'||c.type==='graphic').map(c=>({id:c.id,type:c.type,text:c.typography?.text||null,protected:!!c.metadata?.protected,editable:c.metadata?.editable!==false,track_locked:!!p.tracks.find(t=>t.id===c.trackId)?.locked,caption_source:c.metadata?.captionSourceClipId||null})),
  animation_context:{mask_semantics:'properties.layer_mask.cx/cy/width/height/feather animate numeric normalized geometry on an existing mask. Center 0–1, sizes >0 through 2, feather 0–0.5. Shape/invert and path vertices/topology remain static; a path uses closed cubic segments and even-odd fill inside the animated mask box. Bounded native easing only, no spring. Mask uses clip-local ticks and multiplies source alpha before transforms. Removing a mask removes its mask animation channels.',ticks_per_second:120000,frame_duration_ticks:120000/fps,time_origin:'offsetTick is relative to the clip start, not source time or project time; the clip duration endpoint is allowed.',easing_semantics:'Each destination keyframe easing controls the interval leading to it. spring is an overshoot curve, not a physical spring.',placement_constraint:'Evidence-bound subject-safe/face-safe titles require scene replanning before any animation. Footage/graphic animation also requires replanning while these titles remain.',properties:[...ANIMATION_PROPERTIES],easings:[...ANIMATION_EASINGS,'cubic-bezier(x1,y1,x2,y2), all controls 0..1'],easing_domain:'Optional easingDomain:[start,end] preserves a sliced curve; retain it when revising that segment unless explicitly replacing its easing.',operations:{animate_property:'{clipId, property, keyframes:[{offsetTick, value, easing}, ...]} replaces one property track; at least two strictly increasing, frame-aligned keys.',update_keyframe:'{clipId, property, offsetTick, value, easing} changes an existing key; it does not insert or retime it.',remove_animation:'{clipId, property} removes one existing property track and restores its static transform or mask value.'},renderer_limits:{verifiedNative:structuredClone(BACKENDS.verifiedNative.animation),note:'Operation acceptance is not export approval. Validate the complete project with the chosen renderer; HyperFrames and native delivery have different supported features.'},clips:p.clips.filter(c=>['text','graphic','video'].includes(c.type)).map(c=>({id:c.id,startTick:c.startTick,durationTicks:c.durationTicks,transform:structuredClone(c.transform||{})})),tracks:structuredClone(p.animations||[])},
  baked_elements:p.metadata?.bakedElements||[],caption_styles:p.metadata?.captionStyles||{},precision_note:'Body/face estimates and phrase subtitles, not human-approved anatomy or word alignment.'};
}
module.exports={executeToolPlan,validatePlan,toolContext,captionProjection};
