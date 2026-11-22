// Read-only timing and crop evidence. Does not parse a brief, select an edit,
// rewrite a model response, or infer duration from sparse frame observations.
const integer = (n, label, min = 0) => {
  if (!Number.isSafeInteger(n) || n < min) throw new Error(`INVALID_${label}`);
  return BigInt(n);
};
function rate(fps) {
  return [integer(fps.num, 'FPS', 1), integer(fps.den, 'FPS', 1)];
}
function number(n) {
  const x = Number(n);
  if (!Number.isSafeInteger(x)) throw new Error('TIME_OVERFLOW');
  return x;
}
function ratio(n, d) { return { numerator: number(n), denominator: number(d), seconds: Number(n) / Number(d) }; }

function buildFramePlan(project, assets) {
  const [on, od] = rate(project.fps);
  let cursor = 0;
  const ids = new Set(), frames = [], clips = [];
  for (const c of project.clips) {
    if (!c.id || ids.has(c.id)) throw new Error('DUPLICATE_OR_MISSING_CLIP_ID');
    ids.add(c.id);
    const a = assets[c.asset_id];
    if (!a) throw new Error('MISSING_ASSET');
    const [sn, sd] = rate(a.fps);
    const begin = integer(c.source_in_frame, 'SOURCE_IN'), end = integer(c.source_out_frame, 'SOURCE_OUT', 1);
    if (end <= begin || end > integer(a.frame_count, 'FRAME_COUNT', 1)) throw new Error('SOURCE_BOUNDS');
    if (a.variable_frame_rate === true) throw new Error('VFR_REQUIRES_EXPLICIT_PTS_PLAN');
    const numerator = (end - begin) * sd * on, denominator = sn * od;
    if (numerator % denominator) throw new Error('DURATION_NOT_EXACT_AT_OUTPUT_RATE');
    const count = number(numerator / denominator);
    if (!count) throw new Error('EMPTY_OUTPUT_INTERVAL');
    for (let j = 0; j < count; j++) {
      const sourceFrame = number(begin + BigInt(j) * sn * od / (sd * on));
      frames.push({ output_frame: cursor + j, clip_id: c.id, asset_id: c.asset_id, source_frame: sourceFrame });
    }
    clips.push({ id: c.id, asset_id: c.asset_id, source_sha256: a.sha256,
      source_interval: { start_frame: c.source_in_frame, end_frame_exclusive: c.source_out_frame, fps: a.fps },
      source_start: ratio(begin * sd, sn), source_end: ratio(end * sd, sn),
      timeline_interval: { start_frame: cursor, end_frame_exclusive: cursor + count, fps: project.fps },
      timeline_start: ratio(BigInt(cursor) * od, on), duration: ratio((end-begin)*sd,sn),
      origin: a.origin || null, sampling: 'hold source frame at each output frame start; no interpolation' });
    cursor += count;
  }
  return { endpoint_convention: 'half-open', frames, clips, frame_count: cursor,
    duration: ratio(BigInt(cursor) * od, on), fps: project.fps };
}

function bounds(box) {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) throw new Error('INVALID_REGION');
  return { l: box[0], t: box[1], r: box[0]+box[2], b: box[1]+box[3] };
}
function assessCrop({ crop, width, height, observations, minimumRegions = 1, margin = 0 }) {
  if (![width,height].every(x => Number.isSafeInteger(x) && x > 0)) throw new Error('INVALID_SOURCE_DIMENSIONS');
  if (!Number.isSafeInteger(minimumRegions) || minimumRegions < 1) throw new Error('INVALID_MINIMUM_REGIONS');
  if (!Number.isFinite(margin) || margin < 0) throw new Error('INVALID_MARGIN');
  const b = crop ? bounds(crop) : { l: 0, t: 0, r: width, b: height };
  if (b.l < 0 || b.t < 0 || b.r > width || b.b > height) throw new Error('CROP_SOURCE_BOUNDS');
  const missing = [], clipped = [];
  for (const f of observations) {
    if (f.regions.length < minimumRegions) missing.push(f.frame);
    if (f.regions.some(r => { const q = bounds(r.box); return q.l-margin < b.l || q.t-margin < b.t || q.r+margin > b.r || q.b+margin > b.b; })) clipped.push(f.frame);
  }
  return { observed_frames: observations.length, missing_region_frames: missing, clipped_region_frames: clipped,
    constraints_satisfied: observations.length > 0 && !missing.length && !clipped.length,
    evidence_limit: 'Covers supplied regions only; detection/padding is not a certified head silhouette or aesthetic score.' };
}
function gcd(a,b) { while(b) [a,b]=[b,a%b]; return a; }
function proposeStaticCrop({ width, height, target, observations, zoom = 1, minimumRegions = 1, margin = 0 }) {
  if (!Array.isArray(target) || target.length !== 2) throw new Error('INVALID_TARGET');
  if (!Number.isFinite(margin) || margin < 0) throw new Error('INVALID_MARGIN');
  if (!Number.isSafeInteger(minimumRegions) || minimumRegions < 1) throw new Error('INVALID_MINIMUM_REGIONS');
  if (![width,height,...target].every(x => Number.isSafeInteger(x) && x>0) || !Number.isFinite(zoom) || zoom<1) throw new Error('INVALID_CROP_REQUEST');
  const g=gcd(target[0],target[1]), rw=target[0]/g,rh=target[1]/g;
  const k=Math.floor(Math.min(width/rw,height/rh)/zoom), cw=k*rw,ch=k*rh;
  if(k<1)throw new Error('CROP_TOO_SMALL');
  if(!observations.length || observations.some(f=>f.regions.length<minimumRegions)) return { status:'needs_observations',crop:null,requested_zoom:zoom };
  const regions=observations.flatMap(f=>f.regions.map(r=>bounds(r.box)));
  if (regions.some(r=>r.l<0 || r.t<0 || r.r>width || r.b>height)) throw new Error('REGION_SOURCE_BOUNDS');
  const union={ l:Math.min(...regions.map(r=>r.l)),t:Math.min(...regions.map(r=>r.t)),r:Math.max(...regions.map(r=>r.r)),b:Math.max(...regions.map(r=>r.b)) };
  const loX=Math.max(0,Math.ceil(union.r+margin-cw)),hiX=Math.min(width-cw,Math.floor(union.l-margin));
  const loY=Math.max(0,Math.ceil(union.b+margin-ch)),hiY=Math.min(height-ch,Math.floor(union.t-margin));
  if(loX>hiX || loY>hiY) return { status:'cannot_cover_required_regions',crop:null,requested_zoom:zoom,union,alternatives:['contain source with padding','reduce zoom if feasible','explicitly relax the preserve-regions constraint'] };
  const clamp=(x,l,h)=>Math.max(l,Math.min(h,Math.round(x)));
  const crop=[clamp((union.l+union.r-cw)/2,loX,hiX),clamp((union.t+union.b-ch)/2,loY,hiY),cw,ch];
  return { status:'feasible_static_crop',crop,requested_zoom:zoom,union,
    assessment:assessCrop({crop,width,height,observations,minimumRegions,margin}) };
}
function sparseTimingEvidence(samples) {
  return { sample_frames:[...samples], full_animation_duration:null, easing:null,
    reason:'Sample positions do not establish animation boundaries or the motion between samples.' };
}
module.exports={buildFramePlan,assessCrop,proposeStaticCrop,sparseTimingEvidence};
