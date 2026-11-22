// Executable portrait intent. The model selects intent; EME owns geometry and
// source-time arithmetic. Never accepts model-authored crop coordinates/landmarks.
const { planPortrait } = require('./portrait-framing.js');
const { MediaTime } = require('../engine/time.js');
function fail(code) { throw Object.assign(new Error(code), { code }); }
function exact(n, d) {
  if (n < 0n || d <= 0n || n % d) fail('PORTRAIT_NON_EXACT_TIME');
  const v = Number(n / d);
  if (!Number.isSafeInteger(v)) fail('PORTRAIT_TIME_OVERFLOW');
  return v;
}
function integer(n, min = 0) {
  if (!Number.isSafeInteger(n) || n < min) fail('PORTRAIT_INVALID_INTEGER');
  return BigInt(n);
}
function keys(o, allowed, required = allowed) {
  if (!o || typeof o !== 'object' || Array.isArray(o) || Object.keys(o).some(k => !allowed.includes(k)) || required.some(k => !(k in o))) fail('PORTRAIT_INVALID_FIELDS');
}
function decimal(s) {
  if (typeof s !== 'string' || !/^\d+(\.\d{1,9})?$/.test(s)) fail('PORTRAIT_SECONDS_REQUIRE_DECIMAL_STRING');
  const [a, b = ''] = s.split('.');
  return [BigInt(a + b), 10n ** BigInt(b.length)];
}
function resolveSourceRange(range, source, clip) {
  const n = integer(source.fps.num, 1), d = integer(source.fps.den, 1);
  const count = Number(integer(source.frameCount, 1));
  let start, end;
  if (range.unit === 'seconds') {
    keys(range, ['unit', 'start', 'end']);
    const a = decimal(range.start), b = decimal(range.end);
    const boundary=(v,q)=>source.normalization ? Number((v+q-1n)/q) : exact(v,q);
    start = boundary(a[0] * n, a[1] * d); end = boundary(b[0] * n, b[1] * d);
  } else if(range.unit==='original_frames'){
    keys(range,['unit','start','end']);
    const original=source.normalization?.original;
    if(!original)fail('PORTRAIT_ORIGINAL_FRAME_MAP_REQUIRED');
    const a=Number(integer(range.start)),b=Number(integer(range.end,1));
    if(a>=b||b>original.frameCount)fail('PORTRAIT_SOURCE_BOUNDS');
    const convert=i=>{
      const text=i===original.frameCount?original.endSeconds:original.frameStartSeconds[i];
      const [v,q='1']=text.split('/');const numerator=BigInt(v)*n,denominator=BigInt(q)*d;
      return Number((numerator+denominator-1n)/denominator);
    };
    start=convert(a);end=convert(b);
  } else if (range.unit === 'frames') {
    keys(range, ['unit', 'start', 'end']);
    start = Number(integer(range.start)); end = Number(integer(range.end, 1));
  } else if (range.unit === 'tail_frames') {
    keys(range, ['unit', 'count']); end = count; start = count - Number(integer(range.count, 1));
  } else if (range.unit === 'keep') {
    keys(range, ['unit']);
    start = exact(integer(clip.source.trimInTick || 0) * n, 120000n * d);
    end = exact(integer(clip.source.trimOutTick ?? ((clip.source.trimInTick || 0) + clip.durationTicks)) * n, 120000n * d);
  } else fail('PORTRAIT_UNKNOWN_SOURCE_UNIT');
  if (start < 0 || end <= start || end > count) fail('PORTRAIT_SOURCE_BOUNDS');
  return { start, end, trimInTick: exact(BigInt(start) * 120000n * d, n), trimOutTick: exact(BigInt(end) * 120000n * d, n) };
}
function planPortraitEdit(project, params) {
  keys(params, ['clipId', 'decision', 'subjectId', 'sourceRange', 'framing', 'zoom', 'fitProjectDuration']);
  if (!['balanced_tight', 'balanced_tracking', 'eye_line_tracking', 'keep'].includes(params.framing) || (params.framing === 'keep' && params.zoom !== 1)) fail('PORTRAIT_INVALID_FRAMING');
  if (!['edit', 'preserve', 'needs_input'].includes(params.decision) || typeof params.subjectId !== 'string' || !params.subjectId || typeof params.fitProjectDuration !== 'boolean') fail('PORTRAIT_INVALID_INTENT');
  if (!Number.isFinite(params.zoom) || params.zoom < 1 || params.zoom > 2) fail('PORTRAIT_INVALID_ZOOM');
  const clip = project.clips.find(c => c.id === params.clipId);
  if (!clip || clip.type !== 'video') fail('PORTRAIT_VIDEO_NOT_FOUND');
  if (params.decision !== 'edit') {
    keys(params.sourceRange, ['unit']);
    if (params.sourceRange.unit !== 'keep' || params.framing !== 'keep' || params.zoom !== 1 || params.fitProjectDuration) fail('PORTRAIT_NO_EDIT_CONFLICT');
    return { decision: params.decision, affectedIds: [], diagnostics: { changed: false } };
  }
  const asset = project.assets.find(a => a.id === clip.source?.assetId);
  const evidence = asset?.metadata?.portraitEvidence;
  if (!evidence || evidence.sourceSha256 !== asset.sha256 || evidence.coordinateSpace !== 'source_pixels' || evidence.variableFrameRate !== false) fail('PORTRAIT_BOUND_EVIDENCE_REQUIRED');
  if (evidence.width !== asset.metadata.dimensions?.width || evidence.height !== asset.metadata.dimensions?.height) fail('PORTRAIT_EVIDENCE_DIMENSIONS');
  const interval = resolveSourceRange(params.sourceRange, evidence, clip);
  const durationTicks = interval.trimOutTick - interval.trimInTick;
  const fps = MediaTime.normalizeFps(project.timebase.fps);
  const outputFrames = exact(BigInt(durationTicks) * BigInt(fps.numerator), 120000n * BigInt(fps.denominator));
  // The native path currently implements exact integer downsampling, no hidden
  // retiming/interpolation or rounding of a fractional source frame.
  exact(integer(evidence.fps.num, 1) * BigInt(fps.denominator), integer(evidence.fps.den, 1) * BigInt(fps.numerator));
  const subjectId = params.subjectId === 'auto' ? evidence.defaultSubjectId : params.subjectId;
  if (params.framing !== 'keep' && !subjectId) fail('PORTRAIT_SUBJECT_SELECTION_REQUIRED');
  const observations = evidence.subjects?.[subjectId];
  let framing;
  if (params.framing !== 'keep') {
    if (!Array.isArray(observations)) fail('PORTRAIT_UNKNOWN_SUBJECT');
    const selected = observations.filter(o => o.frame >= interval.start && o.frame < interval.end);
    if(params.framing==='balanced_tight'){
      framing = planPortrait({ width: evidence.width, height: evidence.height, target: [project.canvas.width, project.canvas.height], observations: selected, interval: [interval.start, interval.end], zoom: params.zoom, preserveShoulders: false });
      if (framing.status !== 'body_balanced') fail('PORTRAIT_' + framing.status.toUpperCase());
    }else framing=require('../portrait/tracking').planTracking({width:evidence.width,height:evidence.height,target:[project.canvas.width,project.canvas.height],observations:selected,interval:[interval.start,interval.end],zoom:params.zoom,eyeLine:params.framing==='eye_line_tracking',fps:evidence.fps.num/evidence.fps.den});
    const [x, y, , height] = framing.crop;
    if (!framing.rows && selected.some(o => !Number.isFinite(o.shoulderY) || o.shoulderY < y || o.shoulderY >= y + height || o.headTop >= y + height)) fail('PORTRAIT_VERTICAL_BODY_EXCLUDED');
  } else {
    const crop = clip.properties?.reframing?.crop_rect;
    if (!crop) fail('PORTRAIT_EXISTING_CROP_REQUIRED');
    framing = { crop: [crop.x, crop.y, crop.width, crop.height], metrics: { preservedExistingCrop: true } };
  }
  const [x, y, width, height] = framing.crop;
  const cropTrack=framing.rows?{source_sha256:asset.sha256,frames:framing.rows}:params.framing==='keep'?clip.properties?.reframing?.crop_track:null;
  if(cropTrack){const covered=new Set(cropTrack.frames.map(r=>r.frame));for(let f=interval.start;f<interval.end;f++)if(!covered.has(f))fail('PORTRAIT_TRACKING_RANGE_NOT_COVERED');}
  if ((project.animations || []).some(a => a.clipId === clip.id) || Object.entries(clip.transform || {}).some(([k, v]) => v !== ({ x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, anchorX: .5, anchorY: .5 })[k])) fail('PORTRAIT_EXISTING_TRANSFORM_REQUIRES_REVIEW');
  const audioIds = clip.metadata?.linkedAudioClipIds || project.clips.filter(c => c.type === 'audio' && c.id === 'audio-' + clip.id).map(c => c.id);
  if (!Array.isArray(audioIds) || new Set(audioIds).size !== audioIds.length) fail('PORTRAIT_INVALID_AUDIO_LINKS');
  const affectedIds = [clip.id, ...audioIds];
  for (const id of affectedIds) {
    const c = project.clips.find(c => c.id === id);
    if (!c || project.tracks.find(t => t.id === c.trackId)?.locked || c.metadata?.protected || c.metadata?.editable === false) fail('PORTRAIT_PROTECTED_OR_MISSING_CLIP');
    if (id !== clip.id && (c.type !== 'audio' || c.startTick !== clip.startTick || c.durationTicks !== clip.durationTicks || (c.source?.trimInTick || 0) !== (clip.source.trimInTick || 0))) fail('PORTRAIT_AUDIO_LINK_MISMATCH');
    const a = project.assets.find(a => a.id === c.source?.assetId);
    if (a?.metadata?.duration !== undefined && interval.trimOutTick > MediaTime.secondsToTicks(a.metadata.duration)) fail('PORTRAIT_LINKED_SOURCE_TOO_SHORT');
  }
  if (params.fitProjectDuration && project.clips.some(c => !affectedIds.includes(c.id))) fail('PORTRAIT_DURATION_WOULD_CHANGE_OTHER_LAYERS');
  return { decision: 'edit', affectedIds, clipId: clip.id, durationTicks, trimInTick: interval.trimInTick, trimOutTick: interval.trimOutTick,
    projectDurationTicks: params.fitProjectDuration ? clip.startTick + durationTicks : null,
    reframing: { ...clip.properties?.reframing, crop_rect: { x, y, width, height },crop_track:cropTrack, source_frame_range: { start: interval.start, end: interval.end, fps: evidence.fps, source_sha256: asset.sha256 }, subject_id: params.framing === 'keep' ? (clip.properties?.reframing?.subject_id || subjectId || params.subjectId) : subjectId, policy: params.framing },
    diagnostics: { changed: true, outputFrames, framing: framing.metrics, normalization:evidence.normalization?{originalSha256:evidence.normalization.original.sha256,requestedRange:params.sourceRange,editableFrameRange:[interval.start,interval.end],selectedOriginalFrames:evidence.normalization.outputToOriginalFrame.slice(interval.start,interval.end),boundaryPolicy:'ceil to first editable frame at/after requested boundary; at most one 30fps frame of boundary quantization'}:null, computation: 'EME deterministic source-time and body-geometry compiler, not model-predicted crop coordinates' } };
}
module.exports = { planPortraitEdit, resolveSourceRange };
