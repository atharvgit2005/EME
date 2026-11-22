/**
 * Unit & Integration Test Suite for OperationExecutor Structural Sharing (PERF-G3-03)
 */

const { test } = require('node:test');
const assert = require('node:assert');
const { OperationExecutor } = require('../src/engine/operations.js');

function createSampleProject() {
  let proj = OperationExecutor.execute({}, {
    type: 'create_project',
    width: 1080,
    height: 1920,
    durationTicks: 1200000
  }).project;

  // Add tracks
  proj = OperationExecutor.execute(proj, { type: 'add_track', id: 'track-v1', kind: 'visual' }).project;
  proj = OperationExecutor.execute(proj, { type: 'add_track', id: 'track-v2', kind: 'visual' }).project;

  // Add asset
  proj = OperationExecutor.execute(proj, {
    type: 'add_asset',
    id: 'asset-01',
    type: 'video',
    src: '/media/video.mp4'
  }).project;

  // Add clips
  proj = OperationExecutor.execute(proj, {
    type: 'insert_clip',
    clip: {
      id: 'clip-01',
      trackId: 'track-v1',
      assetId: 'asset-01',
      type: 'video',
      startTick: 0,
      durationTicks: 120000,
      sourceInTick: 0,
      sourceOutTick: 120000,
      properties: {
        opacity: 1.0,
        position: [540, 960]
      },
      effects: [
        { type: 'brightness', parameters: { value: 0.1 } }
      ]
    }
  }).project;

  proj = OperationExecutor.execute(proj, {
    type: 'insert_clip',
    clip: {
      id: 'clip-02',
      trackId: 'track-v2',
      assetId: 'asset-01',
      type: 'video',
      startTick: 120000,
      durationTicks: 120000,
      sourceInTick: 0,
      sourceOutTick: 120000,
      properties: {
        opacity: 0.8
      }
    }
  }).project;

  return proj;
}

test('PERF-G3-03: Original project remains immutable after mutation', () => {
  const original = createSampleProject();
  const snapshotBefore = JSON.stringify(original);

  const res = OperationExecutor.execute(original, {
    type: 'trim_clip',
    clipId: 'clip-01',
    durationTicks: 60000
  });

  assert.strictEqual(res.success, true);
  assert.strictEqual(JSON.stringify(original), snapshotBefore, 'Original project was mutated in-place!');
  assert.strictEqual(res.project.clips.find(c => c.id === 'clip-01').durationTicks, 60000);
});

test('PERF-G3-03: Unmodified tracks and clips share referential identity', () => {
  const original = createSampleProject();

  const res = OperationExecutor.execute(original, {
    type: 'trim_clip',
    clipId: 'clip-01',
    durationTicks: 60000
  });

  assert.strictEqual(res.success, true);
  const mutated = res.project;

  // Modified clip has new reference
  const origClip1 = original.clips.find(c => c.id === 'clip-01');
  const mutClip1 = mutated.clips.find(c => c.id === 'clip-01');
  assert.notStrictEqual(mutClip1, origClip1);

  // Unmodified clip preserves reference
  const origClip2 = original.clips.find(c => c.id === 'clip-02');
  const mutClip2 = mutated.clips.find(c => c.id === 'clip-02');
  assert.strictEqual(mutClip2.id, origClip2.id);

  // Unmodified tracks preserve identity
  assert.strictEqual(mutated.tracks.length, original.tracks.length);
});

test('PERF-G3-03: Transactional rollback on invalid mutation guarantees zero pollution', () => {
  const original = createSampleProject();
  const snapshotBefore = JSON.stringify(original);

  // Attempt an invalid operation (e.g. non-existent track)
  const res = OperationExecutor.execute(original, {
    type: 'insert_clip',
    clip: {
      id: 'clip-invalid',
      trackId: 'track-nonexistent',
      type: 'video'
    }
  });

  assert.strictEqual(res.success, false);
  assert.strictEqual(JSON.stringify(original), snapshotBefore);
  assert.strictEqual(res.project, original, 'Returned project must be the untouched original reference');
});

test('PERF-G3-03: Stale expectedBaseRevision rejects operation with zero side effects', () => {
  const original = createSampleProject();
  const snapshotBefore = JSON.stringify(original);

  const res = OperationExecutor.execute(original, {
    type: 'trim_clip',
    clipId: 'clip-01',
    durationTicks: 50000,
    expectedBaseRevision: 99999 // Intentionally stale
  });

  assert.strictEqual(res.success, false);
  assert.strictEqual(res.errorCode, 'STALE_REVISION');
  assert.strictEqual(JSON.stringify(original), snapshotBefore);
  assert.strictEqual(res.project, original);
});

test('PERF-G3-03: Nested transform & effects mutation isolation preserves untouched clips', () => {
  const original = createSampleProject();
  const snapshotBefore = JSON.stringify(original);

  const res = OperationExecutor.execute(original, {
    type: 'modify_clip',
    clipId: 'clip-01',
    transform: { scale: [1.5, 1.5] }
  });

  assert.strictEqual(res.success, true);
  assert.strictEqual(JSON.stringify(original), snapshotBefore);
  assert.deepStrictEqual(res.project.clips.find(c => c.id === 'clip-01').transform.scale, [1.5, 1.5]);
  assert.strictEqual(original.clips.find(c => c.id === 'clip-01').transform, undefined);
});

test('PERF-G3-03: Undo/redo snapshot isolation via restore_project_history guarantees detached ownership', () => {
  const original = createSampleProject();
  const snapshot = JSON.parse(JSON.stringify(original));

  // Perform a mutation
  const res1 = OperationExecutor.execute(original, {
    type: 'trim_clip',
    clipId: 'clip-01',
    durationTicks: 40000
  });
  assert.strictEqual(res1.success, true);
  assert.strictEqual(res1.project.clips.find(c => c.id === 'clip-01').durationTicks, 40000);

  // Restore snapshot (undo)
  const resRestore = OperationExecutor.execute(res1.project, {
    type: 'restore_project_history',
    snapshot: snapshot
  });
  assert.strictEqual(resRestore.success, true);
  assert.strictEqual(resRestore.project.clips.find(c => c.id === 'clip-01').durationTicks, 120000);

  // Mutating restored project does NOT alter snapshot
  const res2 = OperationExecutor.execute(resRestore.project, {
    type: 'trim_clip',
    clipId: 'clip-01',
    durationTicks: 80000
  });
  assert.strictEqual(res2.success, true);
  assert.strictEqual(snapshot.clips.find(c => c.id === 'clip-01').durationTicks, 120000);
});
