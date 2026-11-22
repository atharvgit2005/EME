const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { PortraitAnalysisService, assertEvidence } = require('../src/portrait/service');
const { fileHash } = require('../src/scene/service');
const { OperationExecutor: E } = require('../src/engine/operations');
const { importOperations } = require('../src/studio/plans');
const { StudioServer } = require('../src/studio/server');
const { summary, projectContext } = require('../src/portrait/context');

function fixture() {
  const evidence = { schemaVersion: 1, sourceSha256: 'a'.repeat(64), coordinateSpace: 'source_pixels', status: 'complete',
    width: 640, height: 360, fps: { num: 30, den: 1 }, frameCount: 60, variableFrameRate: false,
    defaultSubjectId: 'person-1', subjects: { 'person-1': Array.from({ length: 60 }, (_, frame) =>
      ({ frame, left: 260, right: 580, headTop: 20, shoulderY: 190, confidence: .99 })) },
    coverage: { decodedFrames: 60, missingFrames: [], multiplePeopleFrames: [], shotBoundaryFrames: [] } };
  const media = { id: 'source', name: 'New footage', type: 'video', path: '/unused.mp4', sha256: evidence.sourceSha256,
    duration: 2, width: 640, height: 360, hasAudio: false, portraitEvidence: evidence,
    portraitAnalysis: { status: 'complete', defaultSubjectId: 'person-1' } };
  const project = E.execute({}, { type: 'create_project', params: { canvas: { width: 270, height: 480 },
    timebase: { fps: { numerator: 30, denominator: 1 }, durationTicks: 240000 } } }).project;
  return { evidence, media, project };
}
function apply(p, ops) { for (const op of ops) { const r = E.execute(p, op); assert.equal(r.success, true, r.error); p = r.project; } return p; }

test('Agent context reports exact coverage gaps without sending landmark rows or changing canonical evidence', () => {
  const { project, media, evidence } = fixture(); evidence.subjects['person-1'].splice(20, 2);
  const p = apply(project, importOperations(project, media)); const original = structuredClone(p);
  const context = projectContext(p), e = context.assets[0].metadata.portraitEvidence;
  assert.equal(e.summaryOnly, true);
  assert.deepEqual(e.subjects['person-1'].sourceFrameRanges, [[0, 20], [22, 60]]);
  assert.equal(e.subjects['person-1'].observedFrames, 58);
  assert.deepEqual(p, original); assert.equal(p.assets[0].metadata.portraitEvidence.subjects['person-1'].length, 58);
  assert.equal(summary(undefined), undefined);
});

test('A new portrait import measures torso balance through the real executor; evidence is carried into the asset', () => {
  const { project, media } = fixture(); const after = apply(project, importOperations(project, media));
  assert.equal(project.clips.length, 0);
  assert.equal(after.assets[0].metadata.portraitEvidence.defaultSubjectId, 'person-1');
  const c = after.clips[0]; assert.equal(c.metadata.portraitAutoFraming.status, 'applied');
  assert.equal(c.properties.reframing.subject_id, 'person-1');
  assert.ok(Math.abs(c.properties.reframing.crop_rect.x + c.properties.reframing.crop_rect.width / 2 - 420) < 1);
  assert.deepEqual(c.properties.reframing.source_frame_range.start, 0);
});
test('Import cannot silently choose between people, invent missing frames or mutate existing clips', () => {
  for (const change of [e => { e.defaultSubjectId = null; e.subjects['person-2'] = []; },
    e => e.subjects['person-1'].splice(20, 1)]) {
    const { project, media } = fixture(); change(media.portraitEvidence);
    const ops = importOperations(project, media);
    assert.equal(ops.some(o => o.type === 'reframe_portrait'), false);
    const after = apply(project, ops); assert.equal(after.clips[0].metadata.portraitAutoFraming.status, 'needs_input');
    const old = structuredClone(after.clips[0]); const nextMedia = { ...media, id: 'second' };
    const next = apply(after, importOperations(after, nextMedia, { extend: true }));
    assert.deepEqual(next.clips[0], old);
  }
});
test('Auto subject resolves observed IDs; missing auto selection fails atomically', () => {
  const { project, media } = fixture(); const p = apply(project, importOperations(project, media));
  const op = { type: 'reframe_portrait', params: { clipId: p.clips[0].id, subjectId: 'auto', decision: 'edit',
    framing: 'balanced_tight', sourceRange: { unit: 'frames', start: 15, end: 45 }, zoom: 1, fitProjectDuration: true } };
  const good = E.execute(p, op); assert.equal(good.success, true, good.error); assert.equal(good.project.clips[0].properties.reframing.subject_id, 'person-1');
  p.assets[0].metadata.portraitEvidence.defaultSubjectId = null;
  const bad = E.execute(p, op); assert.equal(bad.success, false); assert.strictEqual(bad.project, p);
});
test('Analysis validation rejects swapped hashes, duplicate frames and ambiguous defaults', () => {
  const { evidence: e } = fixture(); assertEvidence(e, e.sourceSha256);
  assert.throws(() => assertEvidence(e, 'b'.repeat(64)), /INVALID_ANALYSIS/);
  const duplicate = structuredClone(e); duplicate.subjects['person-1'].push(duplicate.subjects['person-1'][0]);
  assert.throws(() => assertEvidence(duplicate, e.sourceSha256), /INVALID_ANALYSIS/);
  e.coverage.multiplePeopleFrames.push(5);
  assert.throws(() => assertEvidence(e, e.sourceSha256), /AMBIGUOUS/);
});
test('Core no-edit path never invokes the analyzer; unavailable runtime leaves original project intact', async () => {
  const { project, media } = fixture(); const p = apply(project, importOperations(project, media));
  const service = new PortraitAnalysisService({ runtime: '/missing/portrait-runtime' });
  const op = { type: 'reframe_portrait', params: { clipId: p.clips[0].id, subjectId: 'auto', decision: 'preserve',
    framing: 'keep', sourceRange: { unit: 'keep' }, zoom: 1, fitProjectDuration: false } };
  assert.strictEqual((await service.execute(p, op)).project, p);
  op.params.decision = 'edit'; op.params.framing = 'balanced_tight';
  const r = await service.execute(p, op); assert.equal(r.success, false); assert.strictEqual(r.project, p);
  assert.match(r.error, /NOT_CONFIGURED/);
});

const installed = new PortraitAnalysisService().status().configured;
test('Real CPU worker: no-person video, cache reuse and corruption, source hash, Studio upload integration', { skip: !installed }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eme-body-test-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const video = path.join(root, 'blank.mkv');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=320x180:r=30:d=0.4', '-c:v', 'ffv1', video]);
  const service = new PortraitAnalysisService({ root: path.join(root, 'cache') });
  const first = await service.analyze(video); assert.equal(first.cached, false); assert.equal(first.evidence.frameCount, 12);
  assert.equal(first.evidence.defaultSubjectId, null); assert.deepEqual(first.evidence.subjects, {});
  assert.equal(first.evidence.coverage.missingFrames.length, 12);
  assert.equal((await service.analyze(video)).cached, true);
  const damaged = JSON.parse(fs.readFileSync(first.cachePath)); damaged.evidence.defaultSubjectId = 'invented';
  fs.writeFileSync(first.cachePath, JSON.stringify(damaged));
  assert.equal((await service.analyze(video)).cached, false);
  await assert.rejects(service.analyze(video, { expectedSha256: 'f'.repeat(64) }), /SOURCE_CHANGED/);
  const server = await new StudioServer({ root: path.join(root, 'studio'), port: 0, portraitService: service }).start();
  t.after(() => server.close());
  const original = server.project();
  const media = await server.mediaFromFile(video, 'blank.mkv');
  assert.equal(media.portraitAnalysis.status, 'complete'); assert.equal(media.portraitAnalysis.cached, true);
  assert.equal(media.portraitEvidence.sourceSha256, fileHash(video));
  assert.deepEqual(server.project(), original); // Analysis alone cannot edit the timeline.
});

test('Variable timestamps and display rotation are normalized automatically with original provenance', { skip: !installed }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eme-body-format-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const vfr = path.join(root, 'variable.mkv');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=320x180:r=30:d=1', '-vf', 'select=not(eq(n\\,10))', '-fps_mode', 'vfr', '-c:v', 'ffv1', vfr]);
  const service = new PortraitAnalysisService({ root: path.join(root, 'cache') });
  const r = await service.analyze(vfr); assert.equal(r.evidence.status, 'complete'); assert.equal(r.media.normalized, true);
  assert.equal(r.evidence.variableFrameRate, false); assert.equal(r.evidence.normalization.original.variableFrameRate, true);
  const original = path.join(root, 'original.mp4'), rotated = path.join(root, 'rotated.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=320x180:r=30:d=0.4', original]);
  execFileSync('ffmpeg', ['-v', 'error', '-display_rotation', '90', '-i', original, '-c', 'copy', rotated]);
  const rr = await service.analyze(rotated); assert.equal(rr.evidence.status, 'complete'); assert.equal(rr.evidence.width, 180); assert.equal(rr.evidence.height, 320); assert.equal(rr.evidence.normalization.original.rotationDegrees, 90);
});

test('Normalizing a source preserves separately supplied dialogue and blocks derived asset collisions',async()=>{
 const {project,media,evidence}=fixture();let p=apply(project,importOperations(project,media));const clip=p.clips[0];
 p=apply(p,[{type:'add_asset',params:{id:'voice',type:'audio',src:'/separate-voiceover.wav',sha256:'b'.repeat(64),metadata:{duration:2}}},{type:'add_track',params:{id:'voice-track',kind:'audio'}},{type:'insert_clip',params:{id:'voiceover',trackId:'voice-track',type:'audio',startTick:clip.startTick,durationTicks:clip.durationTicks,source:{assetId:'voice',trimInTick:0,trimOutTick:clip.durationTicks}}}]);
 p.clips[0].metadata={...p.clips[0].metadata,linkedAudioClipIds:['voiceover']};
 const newHash='c'.repeat(64),normalization={original:{sha256:media.sha256,rotationDegrees:0},outputToOriginalFrame:Array.from({length:60},(_,i)=>i)};const svc=new PortraitAnalysisService();svc.analyze=async()=>({evidence:{...evidence,sourceSha256:newHash,normalization},media:{normalized:true,path:'/upright.mkv',sha256:newHash,normalization},cached:false});
 const operation={type:'reframe_portrait',params:{clipId:clip.id,decision:'edit',subjectId:'auto',sourceRange:{unit:'frames',start:15,end:45},framing:'balanced_tracking',zoom:1,fitProjectDuration:true}};
 const r=await svc.execute(p,operation);assert.equal(r.success,true,r.error);assert.equal(r.project.clips.find(c=>c.id==='voiceover').source.assetId,'voice');assert.equal(r.project.clips.find(c=>c.id==='voiceover').source.trimInTick,60000);assert.equal(r.project.assets.find(a=>a.id===media.id).sha256,media.sha256);
 const collision=structuredClone(p);collision.assets.push({id:media.id+'-upright-'+newHash.slice(0,12),src:'/wrong',sha256:'d'.repeat(64),type:'video'});const bad=await svc.execute(collision,operation);assert.equal(bad.success,false);assert.equal(bad.error,'PORTRAIT_DERIVED_ASSET_ID_COLLISION');assert.deepEqual(bad.project,collision);
});

test('New Studio imports switch from a static crop to measured tracking for a moving torso',()=>{
 const {project,media}=fixture();media.portraitEvidence.subjects['person-1'].forEach((r,i)=>{r.left=180+i*2;r.right=380+i*2;});const ops=importOperations(project,media);const framing=ops.find(o=>o.type==='reframe_portrait');assert.equal(framing.params.framing,'balanced_tracking');const p=apply(project,ops);assert.equal(p.clips[0].properties.reframing.crop_track.frames.length,60);assert.equal(p.clips[0].metadata.portraitAutoFraming.status,'applied');const context=projectContext(p);assert.equal(context.clips[0].properties.reframing.crop_track.summaryOnly,true);assert.equal(context.clips[0].properties.reframing.crop_track.frames,undefined);assert.equal(p.clips[0].properties.reframing.crop_track.frames.length,60);
});
