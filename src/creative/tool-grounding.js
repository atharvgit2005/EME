// Read-only facts for tool planning. No brief parsing, answer generation or
// repair of model output; the existing tool-plan executor remains authoritative.
const {toolContext, captionProjection}=require('./tool-plan');
const {resolveSourceRange}=require('./portrait-edit');
const fail=code=>{throw Error(code);};
function sourceFor(p,clipId){
 const clip=p.clips.find(c=>c.id===clipId&&c.type==='video');if(!clip)fail('VIDEO_NOT_FOUND');
 const asset=p.assets.find(a=>a.id===clip.source.assetId),e=asset?.metadata?.portraitEvidence;
 if(!e||e.sourceSha256!==asset.sha256)fail('SOURCE_BINDING');
 if(!Number.isSafeInteger(e.frameCount)||e.frameCount<1||!Number.isSafeInteger(e.fps?.num)||e.fps.num<1||!Number.isSafeInteger(e.fps?.den)||e.fps.den<1)fail('INVALID_SOURCE_CLOCK');
 return {clip,asset,e};
}
function inspectRange(p,{clipId,sourceRange={unit:'keep'},subjectId='auto'}){
 const {clip,e}=sourceFor(p,clipId),r=resolveSourceRange(sourceRange,e,clip);
 const subject=subjectId==='auto'?e.defaultSubjectId:subjectId,observations=e.subjects?.[subject]||[];
 const selected=observations.filter(o=>o.frame>=r.start&&o.frame<r.end),body=new Set(selected.map(o=>o.frame)),eyes=new Set(selected.filter(o=>o.face).map(o=>o.frame));
 const n=r.end-r.start,projected=structuredClone(p),c=projected.clips.find(c=>c.id===clipId);
 c.source.trimInTick=r.trimInTick;c.source.trimOutTick=r.trimOutTick;c.durationTicks=r.trimOutTick-r.trimInTick;
 const cues=captionProjection(projected,clipId),ofps=p.timebase.fps.numerator/p.timebase.fps.denominator,outFrames=c.durationTicks/120000*ofps;
 return {clip_id:clipId,selected_subject_id:subject??null,subject_exists:typeof subject==='string'&&Object.hasOwn(e.subjects||{},subject),
  source_range:{start_frame:r.start,end_frame_exclusive:r.end,start_seconds:r.trimInTick/120000,end_seconds:r.trimOutTick/120000,frame_count:n},
  output_frame_count:Number.isInteger(outFrames)?outFrames:null,exact_output_frame_boundary:Number.isInteger(outFrames),
  measured_coverage:{body_frames:body.size,eye_frames:eyes.size,requested_frames:n,body_complete:body.size===n,eyes_complete:eyes.size===n},
  captions:{status:cues.status,word_alignment_verified:cues.wordAlignmentVerified===true,complete_cue_ids:cues.complete.map(c=>c.id),partial_cue_ids:cues.partial,projected_complete_cues:cues.complete},
  note:'These facts describe this explicit range only. They do not change the project, grant permission, select an action or guarantee execution.'};
}
function groundedToolContext(p){
 const context=toolContext(p);
 return {...context,grounding_version:'eme.tool-context.v2',
  clock_definitions:{source:'The entire decoded asset, independent of its current timeline selection.',selection:'The clip source-in/source-out interval. Removing its first second means adding one second to source-in, not setting source-in to 1.',timeline:'Placement in the edited project; not a source coordinate.',frames:'Decoded SOURCE fps. tail_frames counts backwards from the full source end, not the selection end.',original_frames:'Camera frame numbers require an original-to-editing-copy map.'},
  source_inventory:p.assets.filter(a=>a.type==='video').map(a=>{const e=a.metadata?.portraitEvidence,bound=e&&e.sourceSha256===a.sha256&&Number.isSafeInteger(e.frameCount)&&e.frameCount>0&&e.fps?.num>0&&e.fps?.den>0;
   return {asset_id:a.id,source_clock_bound:!!bound,full_source_duration_seconds:bound?e.frameCount*e.fps.den/e.fps.num:null,full_decoded_frame_range:bound?[0,e.frameCount]:null,decoded_source_fps:bound?e.fps:null,observed_subject_ids:bound?Object.keys(e.subjects||{}):[],default_subject_id:bound?e.defaultSubjectId??null:null};}),
  selection_facts:p.clips.filter(c=>c.type==='video').map(c=>{try{return inspectRange(p,{clipId:c.id});}catch(e){return {clip_id:c.id,error:e.message};}}),
  capability_distinctions:{eye_line_tracking:{supported:true,changes:'crop position to stabilize measured eye height',changes_eye_pixels:false,requires:'complete measured eye coverage over the chosen range'},camera_contact:{supported:false,changes:'eye pixels or gaze direction',decision:'requires_tool'},word_karaoke:{supported:false,requires:'word-level alignment and a word-caption tool',decision:'requires_tool'},phrase_captions:{supported:true,selection:'Every requested whole cue must be included. Current selection facts become stale after a trim; inspect the new range or compare source cue intervals.',text:'Copy source-bound complete cues; do not invent or complete clipped words.'},pixel_removal:{supported:false,decision:'requires_tool',note:'Layer deletion cannot remove pixels baked into a source. Exact restoration can require a clean original.'}}};
}
module.exports={groundedToolContext,inspectRange};
