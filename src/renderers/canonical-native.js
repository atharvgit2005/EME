/** Explicit canonical snapshot -> native backend adapter, managed by RenderOrchestrator. */
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { EnvironmentResolver } = require('../engine/environment.js');
const { ProjectManager } = require('../engine/project.js');
const AnimationCurves = require('../engine/animation-curves.js');
const SDRColor = require('./sdr-color.js');
const LayerGroups = require('../engine/layer-groups.js');
const VisualTransitions = require('../engine/transitions.js');
const NativeColorGrade = require('./canonical-color-grade.js');
const LayerMasks = require('../engine/layer-mask.js');
const { digest, fail } = require('../creative/execution-record.js');
const { computeFileSha256BoundedSync: fileHash } = require('../prompt-core/job-orchestrator.js');
const { CompositionRenderer } = require('../creative/composition-renderer.js');
const VERSION = require('./native-capabilities.js').BACKENDS.verifiedNative.version;
const sec = ticks => ticks / 120000;
const number = (v, fallback) => {
  v = v ?? fallback;
  if (!Number.isFinite(v)) fail('ERR_UNSUPPORTED_CANONICAL_PROPERTY', 'Finite numeric values required');
  return v;
};
function only(value, keys, label) {
  for (const key of Object.keys(value || {})) if (!keys.includes(key)) fail('ERR_UNSUPPORTED_CANONICAL_PROPERTY', `${label}.${key}`);
}
function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { encoding: 'utf8', timeout: 120000, maxBuffer: 16 * 1024 * 1024, ...options });
  if (result.status !== 0 || result.error) fail('ERR_NATIVE_RENDER_FAILED', `${cmd}: ${result.error?.message || result.stderr}`);
  return result;
}
function color(value = '#ffffff') {
  if (!/^#[a-fA-F0-9]{6}$/.test(value)) fail('ERR_UNSUPPORTED_CANONICAL_PROPERTY', `Color requires #RRGGBB: ${value}`);
  return value;
}
function keyframeExpression(keyframes, clock, fallback, fps, startTick = 0, durationTicks = 0) {
  if (!keyframes) return String(fallback);
  if (keyframes.some(k => !['linear','hold'].includes(k.easing))) {
    // Exact shared-JS values at actual output frame ticks. A balanced lookup
    // keeps FFmpeg expression depth logarithmic even for long clips.
    const step = 120000 * fps.denominator / fps.numerator;
    const first = Math.ceil(startTick / step), last = Math.ceil((startTick + durationTicks) / step);
    const samples = [{tick:0,value:AnimationCurves.evaluateChannel(keyframes,0,fallback)}];
    for(let frame=first;frame<last;frame++) {
      const tick=Math.round(frame*step)-startTick;
      if(tick>0 && tick<durationTicks) samples.push({tick,value:AnimationCurves.evaluateChannel(keyframes,tick,fallback)});
    }
    samples.push({tick:durationTicks,value:AnimationCurves.evaluateChannel(keyframes,durationTicks,fallback)});
    const tree=(lo,hi)=>{if(lo===hi)return String(samples[lo].value);const mid=Math.floor((lo+hi)/2);const threshold=(samples[mid].tick+samples[mid+1].tick)/2;return `if(lt(${clock},${threshold}),${tree(lo,mid)},${tree(mid+1,hi)})`;};
    return tree(0,samples.length-1);
  }
  let expression=String(keyframes.at(-1).value);
  // Evaluate in integer ticks: subtracting decimal seconds after a trim can
  // put an exact position just below its pixel boundary (e.g. 39.999999),
  // which the subsampled overlay quantizes to a different pixel.
  for(let i=keyframes.length-2;i>=0;i--){const a=keyframes[i],b=keyframes[i+1];expression=`if(lt(${clock},${b.offsetTick}),${b.easing==='hold'?String(a.value):`${a.value}+(${b.value-a.value})*(${clock}-${a.offsetTick})/${b.offsetTick-a.offsetTick}`},${expression})`;}
  return `if(lt(${clock},${keyframes[0].offsetTick}),${keyframes[0].value},${expression})`;
}
class CanonicalNativeAdapter {
  static VERSION = VERSION;
  static stageAssets(snapshot, stagingDir) {
    const staged = new Map();
    for (const asset of snapshot.project.assets) {
      const binding = snapshot.assets.find(a => a.asset_id === asset.id);
      if (!binding || fs.realpathSync(binding.source_path)!==binding.real_path || fileHash(binding.source_path) !== binding.sha256) fail('ERR_ASSET_INTEGRITY_MISMATCH', asset.id);
      const dest = path.join(stagingDir, `asset-${digest(asset.id)}${path.extname(binding.source_path)}`);
      fs.copyFileSync(binding.source_path, dest, fs.constants.COPYFILE_EXCL);
      if (fileHash(dest) !== binding.sha256) fail('ERR_ASSET_INTEGRITY_MISMATCH', asset.id);
      staged.set(asset.id, dest);
    }
    for (const binding of snapshot.assets) {
      if(staged.has(binding.asset_id))continue;
      if(fs.realpathSync(binding.source_path)!==binding.real_path || fileHash(binding.source_path)!==binding.sha256)fail('ERR_ASSET_INTEGRITY_MISMATCH',binding.asset_id);
      const dest=path.join(stagingDir,`aux-${digest(binding.asset_id)}${path.extname(binding.source_path)}`);fs.copyFileSync(binding.source_path,dest,fs.constants.COPYFILE_EXCL);
      if(fileHash(dest)!==binding.sha256)fail('ERR_ASSET_INTEGRITY_MISMATCH',binding.asset_id);staged.set(binding.asset_id,dest);
    }
    return staged;
  }
  static render({ snapshot, stagingDir, outputPath }) {
    const p = snapshot.project;
    ProjectManager.validate(p);
    if (digest(p) !== snapshot.provenance.snapshot_sha256) fail('ERR_COMMITTED_SNAPSHOT_MISMATCH', 'Render snapshot changed');
    if(p.deliveryProfile && ((p.deliveryProfile.truePeakCeiling!==undefined && p.deliveryProfile.truePeakCeiling!==-1) || Object.keys(p.deliveryProfile).some(k=>!['truePeakCeiling','audioMode'].includes(k)) || (p.deliveryProfile.audioMode !== undefined && p.deliveryProfile.audioMode !== 'preserve_level')))fail('ERR_UNSUPPORTED_OUTPUT_PROFILE','Alternative delivery profile requires an explicit implementation');
    if(p.colorGrade!==undefined){NativeColorGrade.validateSupportedGrade(p.colorGrade);if(p.colorGrade.enabled)fail('ERR_NATIVE_COLOR_GRADE','Project-wide grades are unsupported; attach a grade to a video clip');}
    const { width, height } = p.canvas, { fps, durationTicks } = p.timebase;
    if (width % 2 || height % 2 || durationTicks <= 0) fail('ERR_UNSUPPORTED_OUTPUT_PROFILE', 'H264 requires even dimensions and positive duration');
    const rate = `${fps.numerator}/${fps.denominator}`, duration = sec(durationTicks);
    const assets = this.stageAssets(snapshot, stagingDir);
    const tracks = new Map(p.tracks.map(t => [t.id, t]));
    const clips = p.clips.filter(c => !tracks.get(c.trackId).muted).sort((a,b) => tracks.get(a.trackId).zIndex-tracks.get(b.trackId).zIndex || a.startTick-b.startTick || a.id.localeCompare(b.id));
    const dissolveWindows=VisualTransitions.validateProject(p),dissolveClips=new Set(dissolveWindows.flatMap(d=>[d.outgoingId,d.incomingId]));
    if(dissolveWindows.length&&p.clips.some(c=>c.properties?.subject_safe||c.properties?.face_safe?.required))fail('ERR_REVALIDATE_SAFE_LAYOUT_REQUIRED','Dissolves require new scene placement evidence');
    const groupStarts=new Map(),groupEnds=new Map(),groupParents=new Map();
    if((p.layerGroups||[]).length && p.clips.some(c=>c.properties?.subject_safe||c.properties?.face_safe?.required))fail('ERR_REVALIDATE_SAFE_LAYOUT_REQUIRED','Layer grouping requires new verified scene placement');
    LayerGroups.paintUnits(p).filter(unit=>unit.kind==='group').forEach((unit,index)=>{
      const info={...unit,index};groupStarts.set(unit.clips[0].id,info);groupEnds.set(unit.clips.at(-1).id,info);
    });
    const args = ['-nostdin', '-v', 'error', '-n', '-filter_complex_threads', '1'];
    const filters = [`color=c=${color(p.canvas.backgroundColor || '#000000')}:s=${width}x${height}:r=${rate}:d=${duration},format=rgb24[base]`];
    const audioLabels = []; let inputs = 0, layer = 'base';
    const fontEvidence = [], subjectEvidence = [], colorEvidence = [], gradeEvidence = [], animations=new Map();
    for(const animation of p.animations || []){
      const clip=p.clips.find(c=>c.id===animation.clipId);
      if(!clip || !['transform.opacity','transform.x','transform.y','transform.scale','transform.scaleX','transform.scaleY','transform.rotation',...LayerMasks.ANIMATION_PROPERTIES].includes(animation.property) || !animation.keyframes?.length)fail('ERR_UNSUPPORTED_CANONICAL_ANIMATION','Unsupported native animation channel');
      if(clip.properties?.subject_safe || clip.properties?.face_safe?.required || (clip.type!=='text' && p.clips.some(c=>c.properties?.subject_safe || c.properties?.face_safe?.required)))fail('ERR_REVALIDATE_SAFE_LAYOUT_REQUIRED','Animated scene geometry requires new verified placement');
      if(LayerMasks.isAnimatedProperty(animation.property)){
        if(!['video','graphic','text'].includes(clip.type)||p.clips.some(c=>c.properties?.subject_safe||c.properties?.face_safe?.required))fail('ERR_REVALIDATE_SAFE_LAYOUT_REQUIRED','Animated masks require visual clips without verified scene placement');
        LayerMasks.validateAnimation(clip.properties?.layer_mask,animation.property,animation.keyframes,clip.durationTicks);
      }
      AnimationCurves.validateKeyframes(animation.keyframes,clip.durationTicks);
      let last=-1;
      for(const k of animation.keyframes){if(!AnimationCurves.nativeEasing(k.easing) || !Number.isFinite(k.value) || !Number.isSafeInteger(k.offsetTick) || k.offsetTick<=last || k.offsetTick>clip.durationTicks)fail('ERR_UNSUPPORTED_CANONICAL_ANIMATION','Invalid or unsupported animation curve');if(animation.property.startsWith('transform.scale') && k.value<=0)fail('ERR_UNSUPPORTED_CANONICAL_ANIMATION','Scale must be positive');if(animation.property==='transform.opacity' && (k.value<0||k.value>1))fail('ERR_UNSUPPORTED_CANONICAL_ANIMATION','Opacity bounds');last=k.offsetTick;}
      const key=`${clip.id}:${animation.property}`;if(animations.has(key))fail('ERR_UNSUPPORTED_CANONICAL_ANIMATION','Duplicate animation channels');animations.set(key,animation.keyframes);
    }
    for (const [i, c] of clips.entries()) {
      only(c,['id','trackId','type','startTick','durationTicks','source','assetId','transform','typography','effects','audio','properties','metadata','colorGrade'],`clip:${c.id}`);
      if (c.startTick + c.durationTicks > durationTicks) fail('ERR_UNSUPPORTED_CANONICAL_PROPERTY', `${c.id}: duration`);
      if(c.colorGrade!==undefined){NativeColorGrade.validateSupportedGrade(c.colorGrade);if(c.colorGrade.enabled&&c.type!=='video')fail('ERR_NATIVE_COLOR_GRADE','Native grades currently apply to video clips only');if(c.colorGrade.enabled&&p.clips.some(v=>v.properties?.subject_safe||v.properties?.face_safe?.required))fail('ERR_REVALIDATE_SAFE_LAYOUT_REQUIRED','Color grading requires new scene placement evidence');}
      only(c.properties, ['reframing', 'optical_distortion', 'curved_typography', 'render_font', 'face_safe', 'text_backing', 'subject_safe', 'layer_mask', 'opacity_fades'], `${c.id}.properties`);
      if(c.properties?.opacity_fades && p.clips.some(v=>v.properties?.subject_safe||v.properties?.face_safe?.required))fail('ERR_REVALIDATE_SAFE_LAYOUT_REQUIRED','Visual fades require new scene placement evidence');
      const layerMask = c.properties?.layer_mask;
      if (layerMask !== undefined) {
        require('../engine/layer-mask').validateMask(layerMask);
        if(c.type==='audio' || c.properties?.subject_safe || c.properties?.face_safe?.required)
          fail('ERR_LAYER_MASK_UNSUPPORTED','Masks require visual clips without evidence-bound safe placement');
      }
      if (c.type === 'audio') continue; // Sample-accurate canonical mixer owns audio below.
      if(groupStarts.has(c.id)){
        const {group,index}=groupStarts.get(c.id),base=`groupbase${index}`;
        groupParents.set(group.id,layer);
        filters.push(`color=c=black@0:s=${width}x${height}:r=${rate}:d=${duration},format=rgba[${base}]`);layer=base;
      }

      only(c.source,['assetId','trimInTick','trimOutTick'],'source');
      if(c.type!=='text' && (c.typography || c.properties?.curved_typography || c.properties?.face_safe || c.properties?.render_font || c.properties?.text_backing || c.properties?.subject_safe))fail('ERR_UNSUPPORTED_CANONICAL_PROPERTY','Required graphic typography/face-safe payload is supported only on text clips');
      const t = c.transform || {};
      only(t, ['x','y','scaleX','scaleY','rotation','opacity','anchorX','anchorY'], 'transform');
      if ((t.anchorX ?? .5) !== .5 || (t.anchorY ?? .5) !== .5) fail('ERR_UNSUPPORTED_CANONICAL_PROPERTY', 'Noncentral transform anchor');
      const sx = number(t.scaleX, 1), sy = number(t.scaleY, 1), opacity = number(t.opacity, 1);
      if (sx <= 0 || sy <= 0 || opacity < 0 || opacity > 1) fail('ERR_UNSUPPORTED_CANONICAL_PROPERTY', 'Invalid transform scale/opacity');
      const start = sec(c.startTick), len = sec(c.durationTicks);
      let src = assets.get(c.source?.assetId || c.assetId);
      let graphic=null;
      if (c.type === 'text') {
        const typo=c.typography || {};
        only(typo,['text','fontAssetId','fontSize','color','textAlign','letterSpacing','lineHeight'],'typography');
        if(typo.letterSpacing || (typo.lineHeight!==undefined && typo.lineHeight!==1.2))fail('ERR_UNSUPPORTED_CANONICAL_PROPERTY','Typography spacing');
        const graphics=require('./graphic-rasterizer.js'),copy=structuredClone(c);
        const binding=snapshot.assets.find(a=>a.source_path===c.properties?.render_font?.path);
        if(binding)copy.properties.render_font.path=assets.get(binding.asset_id);
        const font=graphics.resolveFont(copy,assets);fontEvidence.push({sha256:font.sha256,clip_id:c.id});
        const directory=path.join(stagingDir,`graphic-${i}`);fs.mkdirSync(directory);
        graphic=graphics.rasterizeGraphic({clip:copy,canvas:p.canvas,fps,outputDir:directory,font});src=graphic.inputPath;
        if(c.properties?.subject_safe){
          const subject=c.properties.subject_safe;
          const sceneBinding=snapshot.assets.find(a=>a.source_path===subject.evidence?.path);
          if(!binding || !sceneBinding || sceneBinding.sha256!==subject.evidence.sha256)fail('ERR_SUBJECT_TITLE_BINDING','Font and scene bytes must be bound to the approved execution');
          const doc=JSON.parse(fs.readFileSync(assets.get(sceneBinding.asset_id),'utf8'));
          const subjectVideo=p.clips.find(v=>v.id===subject.videoClipId);
          const actualSource=assets.get(subjectVideo?.source?.assetId || subjectVideo?.assetId);
          if(!actualSource)fail('ERR_SUBJECT_TITLE_BINDING','Tracked footage is unavailable');
          const dimensions=require('./inspector.js').FrameInspector.inspectVideoMetadata(actualSource).video;
          if(dimensions.width!==doc.source.width || dimensions.height!==doc.source.height)fail('ERR_SUBJECT_TITLE_BINDING','Actual source dimensions differ from scene coordinates');
          subjectEvidence.push(require('../scene/title-placement.js').verifySubjectTitle({project:p,clip:c,doc,bounds:graphic.bounds}));
        }
        const safe=c.properties?.face_safe;
        if(safe?.required){
          if(digest(safe.local_bounds)!==digest(graphic.bounds))fail('ERR_GRAPHIC_BOUNDS_MISMATCH','Graphic bounds differ from approved placement');
          require('../creative/visual-evidence.js').requireCoverage({frames:safe.scene_frames},c.startTick,c.durationTicks,fps);
          const videos=p.clips.filter(v=>v.type==='video' && !tracks.get(v.trackId).muted).map(v=>({clip_id:v.id,sha256:digest(v)}));
          if(digest(videos)!==digest(safe.video_bindings))fail('ERR_FACE_SAFE_VIDEO_BINDING','Video composition differs from approved face evidence');
          if(['x','y','scale','scaleX','scaleY','rotation'].some(key=>animations.has(`${c.id}:transform.${key}`)))fail('ERR_FACE_SAFE_ANIMATION_UNSUPPORTED','Required placement cannot use additional position animation');
          graphics.assertFaceSafe(graphics.transformedBounds(graphic.bounds,p.canvas,t),safe.scene_frames,p.canvas,safe.margin_px);
        }
      }
      if (!src) fail('ERR_UNSUPPORTED_CANONICAL_PROPERTY', `No bound source for ${c.id}`);
      const input = inputs++;
      if(graphic?.sequence)args.push('-framerate',rate,'-start_number','0');
      else if (c.type === 'text' || c.type === 'graphic') args.push('-loop','1','-framerate',rate);
      args.push('-i', src);
      if(dissolveClips.has(c.id)){const measured=require('./inspector.js').FrameInspector.inspectVideoMetadata(src);if(measured.duration*120000+1<(c.source?.trimOutTick??((c.source?.trimInTick||0)+c.durationTicks)))fail('ERR_TRANSITION_SOURCE_RANGE','Measured source duration does not cover the requested dissolve clip');}
      const trim = sec(c.source?.trimInTick || 0);
      if (c.source?.trimOutTick !== undefined && c.source.trimOutTick - (c.source.trimInTick || 0) !== c.durationTicks) fail('ERR_UNSUPPORTED_CANONICAL_PROPERTY', 'Speed changes/source duration mismatch');
      only(c.audio,['volume'],'visual clip audio');
      if (c.audio && number(c.audio.volume, 1) !== 0) fail('ERR_UNSUPPORTED_CANONICAL_PROPERTY', 'Declare source dialogue as an explicit audio track');
      let chain = `[${input}:v]trim=start=${trim}:duration=${len},setpts=PTS-STARTPTS`;
      let sourceFrames = c.properties?.reframing?.source_frame_range;
      // Ordinary imported clips also need exact sampling when source and output
      // rates differ. Overlay's timestamp rounding alone can select the next
      // source frame at 30 -> 15 fps. Use native frame indices when representable.
      if (!sourceFrames && c.type === 'video') {
        const measured = require('./inspector.js').FrameInspector.inspectVideoMetadata(src).video.fps;
        const first = (c.source?.trimInTick || 0) * measured / 120000;
        const last = ((c.source?.trimInTick || 0) + c.durationTicks) * measured / 120000;
        const step = measured * fps.denominator / fps.numerator;
        if (Number.isSafeInteger(measured) && [first,last,step].every(Number.isSafeInteger) && step >= 1 && (last-first)%step===0) sourceFrames = { start:first,end:last,fps:{num:measured,den:1},source_sha256:p.assets.find(a=>a.id===c.source?.assetId)?.sha256 };
      }
      if (sourceFrames) {
        const bound = p.assets.find(a => a.id === c.source?.assetId);
        const info = require('./inspector.js').FrameInspector.inspectVideoMetadata(src).video;
        const { start: first, end: last, fps: sfps } = sourceFrames;
        if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 0 || last <= first || !Number.isSafeInteger(sfps?.num) || !Number.isSafeInteger(sfps?.den) || sfps.num <= 0 || sfps.den <= 0 || sourceFrames.source_sha256 !== bound?.sha256) fail('ERR_SOURCE_FRAME_BINDING', 'Invalid frame/source binding');
        const step = sfps.num * fps.denominator / (sfps.den * fps.numerator);
        if (!Number.isSafeInteger(step) || step < 1 || (last-first) % step || first*120000*sfps.den !== (c.source.trimInTick || 0)*sfps.num || last*120000*sfps.den !== (c.source.trimOutTick ?? ((c.source.trimInTick || 0)+c.durationTicks))*sfps.num) fail('ERR_SOURCE_FRAME_BINDING', 'Frame interval differs from canonical timing');
        const actualRate = info.fps;
        if (typeof actualRate !== 'number' || Math.abs(actualRate - sfps.num/sfps.den) > .001) fail('ERR_SOURCE_FRAME_BINDING', 'Measured source fps differs from evidence');
        chain = `[${input}:v]trim=start_frame=${first}:end_frame=${last},select=not(mod(n\\,${step})),setpts=N*${fps.denominator}/(${fps.numerator}*TB)`;
      }
      if(c.type==='video'){const profile=SDRColor.profile(src);chain+=','+SDRColor.inputFilter(profile);colorEvidence.push({clip_id:c.id,...profile});if(c.colorGrade?.enabled){const compiled=NativeColorGrade.compile(c.colorGrade,path.join(stagingDir,'grades'));chain+=','+compiled.filter;gradeEvidence.push({clip_id:c.id,grade_hash:compiled.gradeHash,cube_sha256:compiled.sha256,size:compiled.size,policy:compiled.policy});}}
      else chain+=',format=rgba';
      const crop = c.properties?.reframing?.crop_rect;
      if (crop) {
        for (const k of ['x','y','width','height']) if (!Number.isSafeInteger(crop[k]) || crop[k] < (k==='width'||k==='height'?1:0)) fail('ERR_INVALID_CROP', k);
        const metadata=require('./inspector.js').FrameInspector.inspectVideoMetadata(src);
        if(crop.x+crop.width>metadata.video.width || crop.y+crop.height>metadata.video.height)fail('ERR_INVALID_CROP','Crop exceeds actual source dimensions');
        if(c.properties?.reframing?.crop_track){
          if(!sourceFrames)fail('ERR_CROP_TRACK_BINDING','Tracked crops require an exact source interval');
          const name='portrait_'+i;
          const track=require('../portrait/tracking').cropCommands({track:c.properties.reframing.crop_track,sourceFrames,sourceHash:p.assets.find(a=>a.id===c.source.assetId).sha256,step:sourceFrames.fps.num*fps.denominator/(sourceFrames.fps.den*fps.numerator),width:metadata.video.width,height:metadata.video.height,name});
          if(track.crop.width!==crop.width||track.crop.height!==crop.height)fail('ERR_CROP_TRACK_BINDING','Static and tracked crop size disagree');
          const commands=path.join(stagingDir,`portrait-${i}.cmd`);fs.writeFileSync(commands,track.commands);
          const escaped=commands.replace(/\\/g,'\\\\').replace(/:/g,'\\:').replace(/'/g,"'\\''");
          chain+=`,sendcmd=f='${escaped}',crop@${name}=${crop.width}:${crop.height}:${track.crop.x}:${track.crop.y}:exact=1`;
        }else chain += `,crop=${crop.width}:${crop.height}:${crop.x}:${crop.y}:exact=1`;
      }
      if(c.type==='video') {
        const metadata=require('./inspector.js').FrameInspector.inspectVideoMetadata(src);
        const sourceWidth=crop?.width || metadata.video.width,sourceHeight=crop?.height || metadata.video.height;
        if(Math.abs(sourceWidth/sourceHeight-width/height)>Math.max(1/width,1/height))fail(crop?'ERR_CROP_ASPECT_MISMATCH':'ERR_EXPLICIT_CROP_REQUIRED','Source region must match canvas aspect within one pixel; supply an explicit compatible crop');
      }
      let visualWidth=width,visualHeight=height,blurPadding=0;
      const hasBlur=(c.effects||[]).some(e=>e.type==='blur'&&(e.parameters?.radius??1)>0);
      if(hasBlur)chain+=`,scale=${width}:${height},setsar=1,format=rgba`;
      const distortion = c.properties?.optical_distortion;
      if (distortion && distortion.enabled!==false) { const d = CompositionRenderer.validateOpticalDistortionParams(distortion); chain += `,lenscorrection=cx=${d.cx}:cy=${d.cy}:k1=${d.k1}:k2=${d.k2}:i=${d.interpolation}`; }
      for (const effect of c.effects || []) {
        const e = effect.parameters || {};
        if (VisualTransitions.isDissolve(effect)) { /* incoming alpha below implements the validated overlap */ }
        else if (effect.type === 'invert') { only(e, [], 'invert'); chain += ',negate'; }
        else if (effect.type === 'brightness') { only(e,['factor'],'brightness'); const factor=number(e.factor,1);if(factor<0)fail('ERR_UNSUPPORTED_RENDERER_FEATURE','Negative brightness factor');chain += `,lutrgb=r='clip(val*${factor},0,255)':g='clip(val*${factor},0,255)':b='clip(val*${factor},0,255)'`; }
        else if (effect.type === 'contrast') { only(e,['factor'],'contrast'); const factor=number(e.factor,1);if(factor<0)fail('ERR_UNSUPPORTED_RENDERER_FEATURE','Negative contrast factor');chain += `,lutrgb=r='clip((val-127.5)*${factor}+127.5,0,255)':g='clip((val-127.5)*${factor}+127.5,0,255)':b='clip((val-127.5)*${factor}+127.5,0,255)'`; }
        else if (effect.type === 'blur') {
          only(e,['radius'],'blur');const sigma=number(e.radius,1);
          if(sigma<0||sigma>1024)fail('ERR_UNSUPPORTED_RENDERER_FEATURE','Blur radius must be between 0 and 1024 project pixels');
          if(sigma>0){const padding=Math.ceil(sigma*4)+2;visualWidth+=padding*2;visualHeight+=padding*2;blurPadding+=padding;
            if(visualWidth>16384||visualHeight>16384||visualWidth*visualHeight>67108864)fail('ERR_UNSUPPORTED_OUTPUT_PROFILE','Blur exceeds the native working surface limit');
            chain+=`,format=rgba,pad=${visualWidth}:${visualHeight}:${padding}:${padding}:color=black@0,format=gbrapf32le,premultiply=inplace=1,gblur=sigma=${sigma}:steps=6,unpremultiply=inplace=1,format=rgba`;
          }
        }
        else if (effect.type === 'transition' && e.effect === 'optical_fisheye_distortion' && distortion && digest(CompositionRenderer.validateOpticalDistortionParams(Object.fromEntries(Object.entries(e).filter(([k])=>k!=='effect')))) === digest(CompositionRenderer.validateOpticalDistortionParams(distortion))) { /* duplicate canonical payload */ }
        else if(effect.type==='transition' && e.effect==='curved_typography' && c.properties?.curved_typography && digest({curve:e.curve,styling:e.styling,animation:e.animation})===digest({curve:c.properties.curved_typography.curve,styling:c.properties.curved_typography.styling,animation:c.properties.curved_typography.animation})){ /* matching canonical geometry */ }
        else fail('ERR_UNSUPPORTED_RENDERER_FEATURE', `${effect.type}:${e.effect || ''}`);
      }
      if (layerMask !== undefined) {
        if(blurPadding){chain+=`,crop=${width}:${height}:${blurPadding}:${blurPadding}:exact=1`;visualWidth=width;visualHeight=height;}
        // Multiply, rather than replace, the existing alpha. Text, transparent
        // graphics and a lower video layer must retain their original coverage.
        const maskInput=inputs++;
        if((p.animations||[]).some(a=>a.clipId===c.id&&LayerMasks.isMaskProperty(a.property))){
          const sequence=require('./mask-rasterizer').rasterizeSequence({clip:c,animations:p.animations,width,height,fps,directory:path.join(stagingDir,`layer-mask-${i}`)});
          args.push('-framerate',rate,'-start_number','0','-i',sequence.inputPath);
        }else{
          const alpha=LayerMasks.rasterizeAlpha(layerMask,width,height),maskPath=path.join(stagingDir,`layer-mask-${i}.pgm`);
          fs.writeFileSync(maskPath,Buffer.concat([Buffer.from(`P5\n${width} ${height}\n255\n`),Buffer.from(alpha)]));
          args.push('-loop','1','-framerate',rate,'-i',maskPath);
        }
        filters.push(chain+`,scale=${width}:${height},setsar=1,format=rgba,split[mask-color-${i}][mask-source-alpha-${i}]`);
        filters.push(`[mask-source-alpha-${i}]alphaextract[mask-existing-${i}]`);
        filters.push(`[mask-existing-${i}][${maskInput}:v]blend=all_expr='A*B/255':shortest=1[mask-product-${i}]`);
        chain=`[mask-color-${i}][mask-product-${i}]alphamerge`;
      }
      const channel=property=>animations.get(`${c.id}:transform.${property}`);
      const firstFrame=Math.ceil(c.startTick/(120000*fps.denominator/fps.numerator));
      const frameClock=name=>`(round((${name}+${firstFrame})*120000*${fps.denominator}/${fps.numerator})-${c.startTick})`;
      const expression=(property,clock,fallback)=>keyframeExpression(channel(property),clock,fallback,fps,c.startTick,c.durationTicks);
      const animatedGeometry=['scale','scaleX','scaleY','rotation'].some(property=>channel(property));
      if(animatedGeometry){
        // Uniform scale multiplies the independent X/Y scale (or its static
        // default). A fixed rotation canvas prevents changing dimensions from
        // moving the layer's pivot or clipping corners between keyframes.
        const max=property=>Math.max(...channel(property).map(k=>k.value));
        const uniformMax=channel('scale')?max('scale'):1;
        const maxW=visualWidth*(channel('scaleX')?max('scaleX'):sx)*uniformMax;
        const maxH=visualHeight*(channel('scaleY')?max('scaleY'):sy)*uniformMax;
        const bound=2*Math.ceil(Math.hypot(maxW,maxH)/2)+4;
        if(bound>16384 || bound*bound>67108864)fail('ERR_UNSUPPORTED_OUTPUT_PROFILE','Animated transform exceeds the native working surface limit');
        // FFmpeg scale's n is version-dependent (FFmpeg9 starts at1).
        // Source PTS is normalized before geometry; derive its zero-based frame.
        const clock=frameClock(`round(t*${fps.numerator}/${fps.denominator})`);
        const ex=`(${expression('scaleX',clock,sx)})*(${expression('scale',clock,1)})`;
        const ey=`(${expression('scaleY',clock,sy)})*(${expression('scale',clock,1)})`;
        chain+=`,format=rgba,scale=w='max(2,2*round(${visualWidth}*(${ex})/2))':h='max(2,2*round(${visualHeight}*(${ey})/2))':eval=frame,setsar=1`;
        chain+=`,pad=${bound}:${bound}:(ow-iw)/2:(oh-ih)/2:color=black@0:eval=frame,rotate='(${expression('rotation',clock,number(t.rotation,0))})*PI/180':ow=${bound}:oh=${bound}:c=none`;
      }else{
        const sw=Math.max(2,Math.round(visualWidth*sx/2)*2),sh=Math.max(2,Math.round(visualHeight*sy/2)*2);
        chain+=`,scale=${sw}:${sh},setsar=1,format=rgba`;
        const rotation=number(t.rotation,0)*Math.PI/180;
        if(rotation)chain+=`,rotate=${rotation}:ow=rotw(${rotation}):oh=roth(${rotation}):c=none`;
      }
      chain+=`,colorchannelmixer=aa=${channel('opacity')?1:opacity}`;
      const fadeExpression=VisualTransitions.alphaExpression(p,c,frameClock('N'));
      if(channel('opacity')||fadeExpression)chain+=`,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='alpha(X,Y)*(${expression('opacity',frameClock('N'),1)})*(${fadeExpression||1})'`;

      // Preserve the canonical integer clock. Decimal second boundaries such
      // as 31/30 can round above FFmpeg's timestamp and hide the first frame.
      chain += `,settb=expr=1/120000,setpts=PTS+${c.startTick}[v${i}]`; filters.push(chain);
      const x = keyframeExpression(animations.get(`${c.id}:transform.x`),`(round(t*120000)-${c.startTick})`,number(t.x,0),fps,c.startTick,c.durationTicks), y = keyframeExpression(animations.get(`${c.id}:transform.y`),`(round(t*120000)-${c.startTick})`,number(t.y,0),fps,c.startTick,c.durationTicks), next = `layer${i}`;
      filters.push(`[${layer}][v${i}]overlay=x='(main_w-overlay_w)/2+${x}':y='(main_h-overlay_h)/2+${y}':enable='gte(round(t*120000),${c.startTick})*lt(round(t*120000),${c.startTick+c.durationTicks})':eof_action=pass:repeatlast=0:format=rgb[${next}]`);
      layer = next;
      if(groupEnds.has(c.id)){
        const {group,index}=groupEnds.get(c.id),gt=LayerGroups.normalizeTransform(group.transform);
        const gw=Math.max(2,2*Math.round(width*gt.scaleX/2)),gh=Math.max(2,2*Math.round(height*gt.scaleY/2));
        const angle=gt.rotation*Math.PI/180,rotatedWidth=Math.ceil(Math.abs(gw*Math.cos(angle))+Math.abs(gh*Math.sin(angle))),rotatedHeight=Math.ceil(Math.abs(gw*Math.sin(angle))+Math.abs(gh*Math.cos(angle)));
        if(gw*gh>67108864||gw>16384||gh>16384||rotatedWidth*rotatedHeight>67108864||rotatedWidth>16384||rotatedHeight>16384)fail('ERR_UNSUPPORTED_OUTPUT_PROFILE','Group transform exceeds native working surface limit');
        let groupChain=`[${layer}]scale=${gw}:${gh},setsar=1,format=rgba,colorchannelmixer=aa=${gt.opacity}`;
        if(angle)groupChain+=`,rotate=${angle}:ow=rotw(${angle}):oh=roth(${angle}):c=none`;
        groupChain+=`[groupvisual${index}]`;filters.push(groupChain);
        const combined=`groupresult${index}`;
        filters.push(`[${groupParents.get(group.id)}][groupvisual${index}]overlay=x='(main_w-overlay_w)/2+${gt.x}':y='(main_h-overlay_h)/2+${gt.y}':eof_action=pass:repeatlast=0:format=rgb[${combined}]`);layer=combined;
      }

    }
    let audioMaster = null;
    if (clips.some(c => c.type === 'audio')) {
      audioMaster = require('../creative/audio-mixer-engine.js').AudioMixerEngine.renderCanonicalTracks({clips,assets,durationTicks,outputPath:path.join(stagingDir,'canonical-master.wav'),preserveLevel:p.deliveryProfile?.audioMode==='preserve_level'});
      args.push('-i',audioMaster.outputPath);
      filters.push(`[${inputs}:a]anull[audio]`);audioLabels.push('[audio]');
    }
    filters.push(`[${layer}]${SDRColor.FINAL_FILTER}[delivery]`);layer='delivery';
    const filterText=filters.join(';');
    const filterScript=path.join(stagingDir,'canonical-filter.txt');fs.writeFileSync(filterScript,filterText);
    args.push('-filter_complex',filterText,'-map',`[${layer}]`);
    if (audioLabels.length) args.push('-map','[audio]','-c:a','aac','-b:a','192k','-ar','48000','-ac','2');
    args.push('-t',String(duration),'-r',rate,'-c:v','libx264','-preset','ultrafast','-crf','18','-pix_fmt','yuv420p',...SDRColor.OUTPUT_ARGS,'-movflags','+faststart',outputPath);
    run(EnvironmentResolver.resolveFfmpeg() || 'ffmpeg', args);
    return { success:true, outputPath, provenance: {...snapshot.provenance, renderer:VERSION, output_profile:{width,height,frame_rate:fps,duration_ticks:durationTicks}, fonts:fontEvidence, subject_titles:subjectEvidence, color:{working_space:'sRGB',policy:SDRColor.VERSION,sources:colorEvidence,grades:gradeEvidence},layer_groups:(p.layerGroups||[]).map(g=>({id:g.id,clipIds:g.clipIds,transform:LayerGroups.normalizeTransform(g.transform),compositing:'isolated_rgba'})), audio_master:audioMaster ? {master_gain_db:audioMaster.master_gain_db,audit:audioMaster.audit} : null}, sha256:fileHash(outputPath) };
  }
}
module.exports = { CanonicalNativeAdapter };
