const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { fileHash } = require('../scene/service.js');
const { durableWrite } = require('../creative/approval-authority.js');
const { digest } = require('../creative/execution-record.js');
const { OperationExecutor } = require('../engine/operations.js');

const ROOT = path.resolve(__dirname, '../..');
const WORKER = path.join(__dirname, 'worker.py');
const { prepareMedia } = require('./normalizer');
function fail(code) { throw Object.assign(new Error(code), { code }); }

function assertEvidence(e, hash) {
  if (!e || e.sourceSha256 !== hash || e.schemaVersion !== 1 || e.coordinateSpace !== 'source_pixels' ||
      !['complete', 'unsupported'].includes(e.status) || !Number.isSafeInteger(e.frameCount) || e.frameCount < 1 ||
      ![e.width, e.height, e.fps?.num, e.fps?.den].every(n => Number.isSafeInteger(n) && n > 0)) fail('PORTRAIT_INVALID_ANALYSIS');
  if (e.status === 'unsupported') return e;
  if (e.variableFrameRate !== false || !e.subjects || !e.coverage || e.coverage.decodedFrames !== e.frameCount) fail('PORTRAIT_INVALID_ANALYSIS');
  const occupied = new Set();
  for (const [id, rows] of Object.entries(e.subjects)) {
    if (!/^person-[1-9]\d*$/.test(id) || !Array.isArray(rows)) fail('PORTRAIT_INVALID_ANALYSIS');
    let previous = -1;
    for (const r of rows) {
      if (!Number.isSafeInteger(r.frame) || r.frame <= previous || r.frame >= e.frameCount || occupied.has(r.frame) ||
          ![r.left, r.right, r.headTop, r.shoulderY, r.confidence].every(Number.isFinite) ||
          r.left < 0 || r.right > e.width || r.right <= r.left || r.headTop < 0 || r.shoulderY <= r.headTop || r.shoulderY >= e.height || r.confidence < .65 || r.confidence > 1) fail('PORTRAIT_INVALID_ANALYSIS');
      occupied.add(r.frame); previous = r.frame;
    }
  }
  if (e.defaultSubjectId !== null && (Object.keys(e.subjects).length !== 1 || !e.subjects[e.defaultSubjectId] ||
      e.coverage.multiplePeopleFrames.length || e.coverage.shotBoundaryFrames.length)) fail('PORTRAIT_AMBIGUOUS_DEFAULT_SUBJECT');
  return e;
}

class PortraitAnalysisService {
  constructor({ root = path.join(ROOT, '.eme/portrait-cache'), runtime = process.env.EME_PORTRAIT_RUNTIME || path.join(ROOT, '.eme/portrait-runtime'),
    python = process.env.EME_PORTRAIT_PYTHON, model = process.env.EME_PORTRAIT_MODEL, timeoutMs = 1800000 } = {}) {
    this.root = path.resolve(root);
    this.python = python || path.join(runtime, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    this.model = model || path.join(runtime, 'pose_landmarker_full.task');
    this.faceModel = path.join(runtime, 'face_landmarker.task');
    this.timeoutMs = timeoutMs;
    this.controllers = new Set();
    this.pending = new Map();
  }
  status() {
    return { configured: fs.existsSync(this.python) && fs.existsSync(this.model),
      eyeTrackingConfigured: fs.existsSync(this.faceModel), setup: 'python3.12 scripts/setup-portrait.py', backend: 'Local CPU pose, segmentation and face landmarks', training: false };
  }
  prepare(file, options = {}) { return prepareMedia(file, { root: this.root, python: fs.existsSync(this.python) ? this.python : 'python3', ...options }); }
  async analyze(file, { expectedSha256, onProgress, signal, preparedMedia } = {}) {
    if (!this.status().configured) fail('PORTRAIT_RUNTIME_NOT_CONFIGURED');
    if(expectedSha256 && fileHash(file)!==expectedSha256)fail('PORTRAIT_SOURCE_CHANGED');
    const media = preparedMedia || await this.prepare(file, {expectedSha256});
    const real = fs.realpathSync(media.path), hash = fileHash(real);
    const identity = { sourceSha256: hash, workerSha256: fileHash(WORKER), flowSha256:fileHash(path.join(__dirname,'flow.py')), modelSha256: fileHash(this.model),
      normalization: media.normalization ? digest(media.normalization) : null, faceModel: fs.existsSync(this.faceModel) ? fileHash(this.faceModel) : null,
      requirementsSha256: fileHash(path.join(ROOT, 'requirements/portrait.txt')), python: fs.realpathSync(this.python) };
    const key = digest(identity), cache = path.join(this.root, key + '.json');
    if (fs.existsSync(cache)) {
      try {
        const saved = JSON.parse(fs.readFileSync(cache));
        if (saved.digest !== digest(saved.evidence) || digest(saved.identity) !== key) throw Error('stale cache');
        return { evidence: assertEvidence(saved.evidence, hash), media, cached: true, cachePath: cache };
      } catch { /* Recompute corrupt/obsolete cache; never consume it as evidence. */ }
    }
    if (this.pending.has(key)) return this.pending.get(key);
    const promise = this.run(real, hash, onProgress, signal).then(evidence => {
      if (fileHash(real) !== hash) fail('PORTRAIT_SOURCE_CHANGED');
      assertEvidence(evidence, hash);
      if(media.normalization)evidence.normalization=media.normalization;
      fs.mkdirSync(this.root, { recursive: true });
      durableWrite(cache, { identity, evidence, digest: digest(evidence) });
      return { evidence, media, cached: false, cachePath: cache };
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, promise);
    return promise;
  }
  run(file, hash, onProgress, signal) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.python, [WORKER], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
      let stdout = '', stderr = '', pendingLine = '', failure;
      const stop = () => { failure = Object.assign(Error('PORTRAIT_CANCELLED'), { code: 'PORTRAIT_CANCELLED' }); child.kill(); };
      this.controllers.add(stop);
      signal?.addEventListener('abort', stop, { once: true });
      if (signal?.aborted) stop();
      const timer = setTimeout(() => { stop(); failure = Error('PORTRAIT_ANALYSIS_TIMEOUT'); }, this.timeoutMs);
      child.stdout.on('data', d => {
        stdout += d;
        if (stdout.length > 32 * 1024 * 1024) { stop(); failure = Error('PORTRAIT_ANALYSIS_TOO_LARGE'); }
      });
      child.stderr.on('data', d => {
        stderr = (stderr + d).slice(-4000); pendingLine += d;
        const lines = pendingLine.split('\n'); pendingLine = lines.pop().slice(-4000);
        for (const line of lines) { try { const p = JSON.parse(line); if (p.progress) onProgress?.(p); } catch {} }
      });
      child.on('error', e => { failure = e; });
      child.on('close', code => {
        clearTimeout(timer); this.controllers.delete(stop); signal?.removeEventListener('abort', stop);
        if (failure) return reject(failure);
        try {
          const data = JSON.parse(stdout);
          if (code !== 0 || data.error) throw Error(data.error || stderr);
          resolve(data);
        } catch (e) { reject(Object.assign(Error(e.message || stderr), { code: 'PORTRAIT_ANALYSIS_FAILED' })); }
      });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify({ path: file, model: this.model, faceModel: fs.existsSync(this.faceModel) ? this.faceModel : null, sourceSha256: hash }));
    });
  }
  // Standalone core API: callers need only imported media + an ordinary intent.
  // No edit or project mutation occurs if analysis/compilation fails.
  async execute(project, operation) {
    if (operation?.type !== 'reframe_portrait' || operation.params?.decision !== 'edit') return OperationExecutor.execute(project, operation);
    try {
      const candidate = structuredClone(project);
      const clip = candidate.clips.find(c => c.id === operation.params.clipId);
      const asset = candidate.assets.find(a => a.id === clip?.source?.assetId);
      if (!asset || asset.type !== 'video') fail('PORTRAIT_VIDEO_NOT_FOUND');
      const preparedMedia=asset.metadata?.normalization?{path:asset.src,sha256:asset.sha256,normalized:false,normalization:asset.metadata.normalization}:undefined;
      const { evidence, cached, media } = await this.analyze(asset.src, { expectedSha256: asset.sha256, preparedMedia });
      if (evidence.status !== 'complete') fail('PORTRAIT_' + evidence.reason.toUpperCase());
      let target=asset;
      if(media.normalized){
        if(operation.params.framing==='keep' && media.normalization.original.rotationDegrees)fail('PORTRAIT_ROTATED_EXISTING_CROP_REQUIRES_REFRAME');
        if(operation.params.framing==='keep' && clip.properties?.reframing?.crop_track)fail('PORTRAIT_NORMALIZED_TRACK_REQUIRES_REFRAME');
        const id=asset.id+'-upright-'+media.sha256.slice(0,12);
        target=candidate.assets.find(a=>a.id===id);
        if(target && (target.sha256!==media.sha256 || target.src!==media.path || target.type!=='video'))fail('PORTRAIT_DERIVED_ASSET_ID_COLLISION');
        if(!target){target={...asset,id,src:media.path,sha256:media.sha256};candidate.assets.push(target);}
        clip.source.assetId=id;
        // Existing separate linked dialogue uses video-relative source seconds.
        // CFR normalization preserves elapsed time, so keep its actual source;
        // never replace a voiceover or processed dialogue with container audio.

      }
      target.metadata = { ...target.metadata, dimensions:{width:evidence.width,height:evidence.height},portraitEvidence: evidence,
        ...(media.normalized?{duration:evidence.frameCount/30,normalization:media.normalization}:{}) };
      const result = OperationExecutor.execute(candidate, operation);
      if (!result.success) return { ...result, project };
      return { ...result, analysis: { cached, defaultSubjectId: evidence.defaultSubjectId, status: evidence.status } };
    } catch (e) { return { success: false, error: e.message, errorCode: e.code || e.message, project }; }
  }
  cancel() { for (const stop of this.controllers) stop(); }
}
module.exports = { PortraitAnalysisService, assertEvidence };
