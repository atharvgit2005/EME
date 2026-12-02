const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  classifyIntent,
  buildEvidence,
  validateAndTranslate,
  planWithLocalModel,
  checkLocalModelHealth,
} = require("../src/studio/local-planner.js");

const SAMPLE_PROJECT = {
  id: "proj-test",
  title: "Test Project",
  canvas: { width: 1080, height: 1920 },
  timebase: { durationTicks: 1200000 },
  assets: [
    { id: "a1", type: "video", metadata: { duration: 4 } },
    { id: "a2", type: "video", metadata: { duration: 3 } },
  ],
  clips: [
    {
      id: "clip-1",
      type: "video",
      trackId: "V1",
      startTick: 0,
      durationTicks: 600000,
      source: { width: 1920, height: 1080 },
    },
    {
      id: "dlg-1",
      type: "audio",
      trackId: "dialogue",
      startTick: 240000,
      durationTicks: 240000,
    },
  ],
};

describe("local-planner", () => {
  it("classifies intents across all 6 trained families", () => {
    assert.equal(classifyIntent("Add caption below chin"), "caption_layout");
    assert.equal(classifyIntent("Auto-reframe video to 9:16 vertical"), "subject_crop");
    assert.equal(classifyIntent("Place whoosh sfx cue"), "sound_constraints");
    assert.equal(classifyIntent("Assemble rough cut shot order"), "timeline_assembly");
    assert.equal(classifyIntent("Revise only title preserving state"), "revision_preservation");
    assert.equal(classifyIntent("Run delivery audit on LUFS and sync"), "delivery_audit");
  });

  it("rescues colliding caption_layout output deterministically", () => {
    const evidence = {
      canvas_px: [1080, 1920],
      safe_rect: [60, 120, 960, 1680],
      face_boxes_over_interval: [[300, 400, 400, 400]],
      measured_text_slots: [
        [320, 500, 300, 60], // collides with face
        [320, 1300, 300, 60], // valid
      ],
    };
    const res = validateAndTranslate(
      "caption_layout",
      { status: "apply", bounds_px: [320, 500, 300, 60] },
      evidence,
      SAMPLE_PROJECT,
      { captionText: "Hello" },
    );
    assert.equal(res.fallbackApplied, true);
    assert.equal(res.operations.length, 1);
    assert.equal(res.operations[0].type, "insert_clip");
    assert.deepEqual(res.operations[0].params.transform, { x: 320, y: 1300, width: 300, height: 60 });
  });

  it("clamps drifting subject_crop output to enclose essential_rect", () => {
    const evidence = {
      source_size: [1920, 1080],
      crop_size: [608, 1080],
      essential_rect: [900, 100, 300, 800],
      preferred_center_x: 1050,
    };
    const res = validateAndTranslate(
      "subject_crop",
      { status: "apply", crop_rect: [200, 0, 608, 1080] }, // misses essential_rect
      evidence,
      SAMPLE_PROJECT,
    );
    assert.equal(res.fallbackApplied, true);
    assert.equal(res.operations.length, 1);
    assert.equal(res.operations[0].type, "set_transform");
    const [x, y, w, h] = res.operations[0].params.transform.cropRect;
    assert.equal(y, 0);
    assert.ok(x <= 900 && x + w >= 1200, "encloses essential_rect horizontally");
    assert.equal(h, 1080);
  });

  it("filters sound_constraints cues overlapping protected speech", () => {
    const evidence = {
      sequence_end_tick: 1200000,
      protected_speech: [[240000, 480000]],
    };
    const res = validateAndTranslate(
      "sound_constraints",
      {
        cues: [
          { event_id: "e_bad", start_tick: 250000, end_tick: 280000 },
          { event_id: "e_ok", start_tick: 600000, end_tick: 630000 },
        ],
      },
      evidence,
      SAMPLE_PROJECT,
    );
    assert.equal(res.fallbackApplied, true);
    assert.equal(res.operations.length, 1);
    assert.equal(res.operations[0].params.source.assetId, "e_ok");
  });

  it("executes mocked planWithLocalModel end-to-end", async () => {
    const mockFetch = async () => ({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: '{"status":"review","failed":["lufs"],"missing":[]}',
            },
          },
        ],
      }),
    });
    const out = await planWithLocalModel({
      prompt: "Audit delivery specs",
      project: SAMPLE_PROJECT,
      fetchImpl: mockFetch,
    });
    assert.equal(out.family, "delivery_audit");
    assert.equal(out.audit.status, "review");
    assert.deepEqual(out.audit.failed, ["lufs"]);
  });

  it("connects to live eme-planner:4b if Ollama is running", async () => {
    const health = await checkLocalModelHealth();
    if (!health.available) return;
    const out = await planWithLocalModel({
      prompt: "Assemble shot order",
      family: "timeline_assembly",
      project: SAMPLE_PROJECT,
    });
    assert.equal(out.family, "timeline_assembly");
    assert.equal(out.operations.length, 2);
    assert.equal(out.operations[0].params.startTick, 0);
  });
});
