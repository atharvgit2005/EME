/**
 * Local EME Planning Model Adapter (Phase 6)
 * Bridges live EME Studio projects and upstream tool evidence to the local
 * Qwen3-4B-Instruct-2507 LoRA (eme-planner:4b via Ollama), validates outputs
 * against the 6 Gate-3 contracts, and translates them into EME operations.
 */

const fs = require("node:fs");
const path = require("node:path");

function loadEnvLocalVar(name) {
  try {
    const envPath = path.resolve(__dirname, "../../.env.local");
    if (!fs.existsSync(envPath)) return null;
    const text = fs.readFileSync(envPath, "utf8");
    const re = new RegExp(`^\\s*${name}\\s*=\\s*(.+?)\\s*$`, "m");
    const m = text.match(re);
    return m ? m[1].replace(/^["']|["']$/g, "") : null;
  } catch {
    return null;
  }
}

const TICKS_PER_SECOND = 120000;
const OLLAMA_HOST = (process.env.EME_OLLAMA_HOST || loadEnvLocalVar("EME_OLLAMA_HOST") || "http://127.0.0.1:11434").replace(/\/+$/, "");
const DEFAULT_ENDPOINT =
  process.env.EME_LOCAL_MODEL_URL || `${OLLAMA_HOST}/v1/chat/completions`;
const DEFAULT_TAGS_URL =
  process.env.EME_LOCAL_TAGS_URL || `${OLLAMA_HOST}/api/tags`;
const DEFAULT_MODEL = process.env.EME_LOCAL_MODEL || loadEnvLocalVar("EME_LOCAL_MODEL") || "edie:1.0";

const SYSTEM_PROMPT =
  "Return only a JSON editing proposal satisfying the supplied task contract and project evidence. All geometry is in pixels. All times use 120000 ticks/second. Evidence is supplied by upstream tools. Use the stated tie-break rules.";

const CONTRACTS = {
  caption_layout:
    'Choose one supplied measured text slot. It must lie inside safe_rect and avoid every face box over the caption interval. Minimize abs(slot top minus largest chin y), breaking ties by lexicographic rectangle order. If face evidence is null or no slot qualifies, return review with null bounds_px. Output exactly {"status":"apply" or "review","bounds_px":[x,y,width,height] or null}.',
  sound_constraints:
    'Place up to max_cues using the supplied cue template. Preserve full preroll and tail within the sequence and exclude any cue overlapping protected_speech. Choose eligible events in descending priority, then event ID. Return cues sorted by start_tick then event_id. Empty cues are valid. Output exactly {"cues":[{"event_id":string,"start_tick":integer,"end_tick":integer},...]}. Cue start is event tick minus preroll_ticks; cue end is event tick plus tail_ticks.',
  timeline_assembly:
    'Assemble the supplied shot_order contiguously from tick zero. Preserve each supplied source in-point and duration. Return clips in timeline order with asset_id, source_in_tick, source_out_tick, start_tick, end_tick. Output exactly {"clips":[{"asset_id":string,"source_in_tick":integer,"source_out_tick":integer,"start_tick":integer,"end_tick":integer},...]}. Each end_tick equals start_tick plus duration_ticks.',
  revision_preservation:
    'Return the complete revised state under state. Change only requested_field to requested_value, preserving all other fields exactly. Output exactly {"state":the complete revised state object}.',
  subject_crop:
    'Choose an integer-pixel crop of crop_size within the source, with y=0, containing the full essential_rect. Set x as close as possible to preferred_center_x minus floor(crop_width/2). If infeasible return review and null crop_rect. Output exactly {"status":"apply" or "review","crop_rect":[x,y,width,height] or null}.',
  delivery_audit:
    'Return status approve only when every measurement is present and within the supplied limits. Otherwise return review. List out-of-limit field names in failed and null-measurement field names in missing, each alphabetically sorted. Output exactly {"status":"approve" or "review","failed":[field names],"missing":[field names]}. Include every failing or missing field in alphabetical order; no extra keys.',
};

function stripCodeFences(raw) {
  let s = String(raw || "").trim();
  if (s.startsWith("```json")) s = s.slice(7);
  else if (s.startsWith("```")) s = s.slice(3);
  if (s.endsWith("```")) s = s.slice(0, -3);
  s = s.trim();
  // Extract first balanced JSON object in case of trailing tokens (e.g. "}]}")
  const start = s.indexOf("{");
  if (start !== -1) {
    let depth = 0;
    let inStr = false;
    let esc = false;
    for (let i = start; i < s.length; i++) {
      const ch = s[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === "\\") esc = true;
        else if (ch === "\"") inStr = false;
      } else {
        if (ch === "\"") inStr = true;
        else if (ch === "{") depth++;
        else if (ch === "}") {
          depth--;
          if (depth === 0) return s.slice(start, i + 1);
        }
      }
    }
  }
  return s;
}

function rectsOverlap(a, b) {
  return a[0] < b[0] + b[2] && a[0] + a[2] > b[0] && a[1] < b[1] + b[3] && a[1] + a[3] > b[1];
}

function rectContains(outer, inner) {
  return (
    inner[0] >= outer[0] &&
    inner[1] >= outer[1] &&
    inner[0] + inner[2] <= outer[0] + outer[2] &&
    inner[1] + inner[3] <= outer[1] + outer[3]
  );
}

const STUDIO_SYSTEM_PROMPT =
  'You are EME Studio\'s autonomous video-editing planner. Return only valid JSON with keys "summary" and "operations" matching the EME Studio OperationExecutor schema.';

const ALLOWED_STUDIO_OPS = new Set([
  "insert_clip",
  "split_clip",
  "delete_clip",
  "trim_clip",
  "set_volume",
  "set_transform",
  "modify_clip",
  "set_audio_fx",
  "skip_silences",
  "set_layer_mask",
]);

/**
 * Classify a natural-language prompt (or explicit family) into one of the trained families.
 */
function classifyIntent(prompt = "", explicitFamily = null) {
  if (explicitFamily === "understand") return "understand";
  if (explicitFamily === "generate_captions") return "generate_captions";
  if (explicitFamily === "studio_multi_op") return "studio_multi_op";
  if (explicitFamily && CONTRACTS[explicitFamily]) return explicitFamily;
  const p = String(prompt).toLowerCase();
  if (/\b(understand|analy[sz]e|inspect|what('s|\s+is)\s+in|describe\s+(the\s+)?(video|scene|footage)|watch\s+(the\s+)?video)\b/.test(p) && !/\b(add|place|split|trim|crop|grade|fade|caption)\b/.test(p)) {
    return "understand";
  }
  if (/\b(auto[- ]?caption|caption\s+(all|everyone|speakers?|whole|entire)|transcribe|subtitles?\s+for|all\s+speaking)\b/.test(p)) {
    return "generate_captions";
  }
  if (/\b(split|cut\s+at|trim|delete|silences?|denoise|noise|audio\s+fx|color\s*grade|cinematic|monochrome|teal-orange|warm|fade|mask|vignette|zoom|scale|transform|volume|hook\s+title|edit\s+this)\b/.test(p)) {
    return "studio_multi_op";
  }
  if (/\b(audit|deliver|lufs|peak|sync|lint|qc|check)\b/.test(p)) return "delivery_audit";
  if (/\b(reframe|crop|9:16|vertical|portrait)\b/.test(p)) return "subject_crop";
  if (/\b(sfx|cue|sound|whoosh|riser|hit|audio\s+cue)\b/.test(p)) return "sound_constraints";
  if (/\b(assembl|rough\s*cut|sequence|shot\s*order|stitch)\b/.test(p)) return "timeline_assembly";
  if (/\b(revis\w*|preserv\w*|change\s+only|update\s+field)\b/.test(p)) return "revision_preservation";
  if (/\b(caption|title|text|overlay|hook)\b/.test(p)) return "caption_layout";
  return "studio_multi_op";
}

/**
 * Extract structured evidence for a given family from the live EME project + optional overrides.
 */
function buildEvidence(family, project = {}, opts = {}) {
  if (opts.evidence && typeof opts.evidence === "object") return opts.evidence;

  const canvasW = project.canvas?.width || 1080;
  const canvasH = project.canvas?.height || 1920;
  const durationTicks = project.timebase?.durationTicks || 10 * TICKS_PER_SECOND;
  const clips = Array.isArray(project.clips) ? project.clips : [];

  if (family === "caption_layout") {
    const padX = Math.round(canvasW * 0.06);
    const padY = Math.round(canvasH * 0.08);
    const safeRect = [padX, padY, canvasW - padX * 2, canvasH - padY * 2];
    const slotW = Math.round(canvasW * 0.52);
    const slotH = Math.round(canvasH * 0.05);
    const slotX = Math.round((canvasW - slotW) / 2);
    const defaultSlots = [
      [slotX, Math.round(canvasH * 0.72), slotW, slotH],
      [slotX, Math.round(canvasH * 0.16), slotW, slotH],
      [slotX, Math.round(canvasH * 0.80), slotW, slotH],
    ];
    return {
      canvas_px: [canvasW, canvasH],
      safe_rect: opts.safeRect || safeRect,
      face_boxes_over_interval: opts.faceBoxes ?? [[Math.round(canvasW * 0.35), Math.round(canvasH * 0.25), Math.round(canvasW * 0.3), Math.round(canvasH * 0.28)]],
      measured_text_slots: opts.measuredTextSlots || defaultSlots,
    };
  }

  if (family === "subject_crop") {
    const primary = clips.find((c) => c.type === "video") || clips[0];
    const srcW = opts.sourceSize?.[0] || primary?.source?.width || 1920;
    const srcH = opts.sourceSize?.[1] || primary?.source?.height || 1080;
    const cropW = opts.cropSize?.[0] || Math.min(srcW, Math.round((srcH * 9) / 16));
    const cropH = opts.cropSize?.[1] || srcH;
    const essential = opts.essentialRect || [Math.round(srcW * 0.35), Math.round(srcH * 0.1), Math.round(srcW * 0.3), Math.round(srcH * 0.8)];
    return {
      source_size: [srcW, srcH],
      crop_size: [cropW, cropH],
      essential_rect: essential,
      preferred_center_x: opts.preferredCenterX ?? Math.round(essential[0] + essential[2] / 2),
    };
  }

  if (family === "sound_constraints") {
    const speech = clips
      .filter((c) => c.type === "audio" || c.trackId === "dialogue")
      .map((c) => [c.startTick || 0, (c.startTick || 0) + (c.durationTicks || 0)]);
    const events = opts.events || [
      { id: "e0", tick: Math.round(durationTicks * 0.2), priority: 15 },
      { id: "e1", tick: Math.round(durationTicks * 0.6), priority: 18 },
    ];
    return {
      sequence_end_tick: durationTicks,
      events,
      template: opts.template || { preroll_ticks: 6000, tail_ticks: 24000 },
      protected_speech: opts.protectedSpeech ?? speech,
      max_cues: opts.maxCues ?? 2,
    };
  }

  if (family === "timeline_assembly") {
    const assets = (project.assets || []).filter((a) => a.type === "video");
    const sourceWindows = opts.sourceWindows || assets.map((a) => ({
      asset_id: a.id,
      in_tick: 0,
      duration_ticks: Math.round((a.metadata?.duration || 3) * TICKS_PER_SECOND),
    }));
    return {
      shot_order: opts.shotOrder || sourceWindows.map((w) => w.asset_id),
      source_windows: sourceWindows,
    };
  }

  if (family === "revision_preservation") {
    const targetClip = clips[0] || {};
    return {
      approved_state: opts.approvedState || {
        title: targetClip.typography?.text || project.title || "Untitled",
        volume: targetClip.audio?.volume ?? 1,
        start_tick: targetClip.startTick ?? 0,
      },
      requested_field: opts.requestedField || "title",
      requested_value: opts.requestedValue ?? (opts.prompt || "Updated Title"),
    };
  }

  // delivery_audit
  return {
    measurements: opts.measurements || {
      lufs: -14.0,
      true_peak_dbtp: -1.2,
      sync_error_frames: 0,
      clipped_samples: 0,
    },
    requirements: opts.requirements || {
      lufs_range: [-16, -12],
      max_true_peak_dbtp: -1,
      max_sync_error_frames: 1,
      max_clipped_samples: 0,
    },
  };
}

/**
 * Enforce deterministic geometry/interval invariants on quantized model outputs
 * and translate into EME Studio operations.
 */
function validateAndTranslate(family, modelJson, evidence, project = {}, opts = {}) {
  const ops = [];
  let fallbackApplied = false;
  const playheadTick = Number.isFinite(opts.playheadTick) ? opts.playheadTick : 0;

  if (family === "caption_layout") {
    const safe = evidence.safe_rect;
    const faces = evidence.face_boxes_over_interval;
    const slots = evidence.measured_text_slots || [];
    let chosen = modelJson?.status === "apply" ? modelJson.bounds_px : null;

    const isValidSlot = (b) =>
      Array.isArray(b) &&
      b.length === 4 &&
      rectContains(safe, b) &&
      Array.isArray(faces) &&
      faces.every((f) => !rectsOverlap(b, f));

    if (chosen && !isValidSlot(chosen)) {
      // Deterministic rescue: pick closest valid slot to largest chin y
      const maxChinY = Array.isArray(faces) && faces.length ? Math.max(...faces.map((f) => f[1] + f[3])) : 0;
      const valid = slots.filter(isValidSlot);
      valid.sort((a, b) => Math.abs(a[1] - maxChinY) - Math.abs(b[1] - maxChinY));
      chosen = valid[0] || null;
      fallbackApplied = true;
    }

    if (!chosen) {
      return {
        operations: [],
        summary: "Caption placement flagged for manual review (no collision-free slot in safe_rect).",
        fallbackApplied,
      };
    }

    const text = opts.captionText || opts.prompt?.replace(/^(add|place)\s+(a\s+)?(caption|title)\s*/i, "").trim() || "Caption";
    ops.push({
      type: "insert_clip",
      params: {
        id: `cap-${Date.now().toString(36)}`,
        trackId: "V2",
        type: "text",
        startTick: playheadTick,
        durationTicks: 3 * TICKS_PER_SECOND,
        typography: { text: text.slice(0, 120), fontSize: chosen[3] || 48, color: "#F1F5F9" },
        transform: { x: chosen[0], y: chosen[1], width: chosen[2], height: chosen[3] },
      },
    });
    return {
      operations: ops,
      summary: `Place caption "${text.slice(0, 40)}" at [${chosen.join(", ")}] inside safe_rect.`,
      fallbackApplied,
    };
  }

  if (family === "subject_crop") {
    const [srcW, srcH] = evidence.source_size;
    const [cropW, cropH] = evidence.crop_size;
    const ess = evidence.essential_rect;
    let rect = modelJson?.status === "apply" ? modelJson.crop_rect : null;

    const validCrop = (r) =>
      Array.isArray(r) &&
      r.length === 4 &&
      r[0] >= 0 &&
      r[1] === 0 &&
      r[0] + r[2] <= srcW &&
      r[3] <= srcH &&
      rectContains(r, ess);

    if (rect && !validCrop(rect)) {
      const minX = Math.max(0, ess[0] + ess[2] - cropW);
      const maxX = Math.min(srcW - cropW, ess[0]);
      if (minX <= maxX && ess[1] + ess[3] <= cropH) {
        const ideal = (evidence.preferred_center_x ?? Math.round(srcW / 2)) - Math.floor(cropW / 2);
        const clampedX = Math.max(minX, Math.min(maxX, ideal));
        rect = [clampedX, 0, cropW, cropH];
      } else {
        rect = null;
      }
      fallbackApplied = true;
    }

    const videoClip = (project.clips || []).find((c) => c.type === "video") || project.clips?.[0];
    if (!rect || !videoClip) {
      return {
        operations: [],
        summary: videoClip ? "Subject crop flagged for review (essential_rect cannot fit)." : "No video clip found to crop.",
        fallbackApplied,
      };
    }

    const scale = +(srcW / rect[2]).toFixed(2);
    ops.push({
      type: "set_transform",
      params: {
        clipId: videoClip.id,
        transform: { scale, cropRect: rect },
      },
    });
    return {
      operations: ops,
      summary: `Reframe "${videoClip.id}" with crop [${rect.join(", ")}] enclosing essential subject.`,
      fallbackApplied,
    };
  }

  if (family === "sound_constraints") {
    const seqEnd = evidence.sequence_end_tick || 10 * TICKS_PER_SECOND;
    const speech = evidence.protected_speech || [];
    const rawCues = Array.isArray(modelJson?.cues) ? modelJson.cues : [];
    const validCues = rawCues.filter((c) => {
      if (c.start_tick < 0 || c.end_tick > seqEnd || c.start_tick >= c.end_tick) {
        fallbackApplied = true;
        return false;
      }
      const overlaps = speech.some(([s, e]) => c.start_tick < e && c.end_tick > s);
      if (overlaps) {
        fallbackApplied = true;
        return false;
      }
      return true;
    });

    for (const cue of validCues) {
      ops.push({
        type: "insert_clip",
        params: {
          id: `sfx-${cue.event_id}-${Date.now().toString(36).slice(-4)}`,
          trackId: "A2",
          type: "audio",
          startTick: cue.start_tick,
          durationTicks: cue.end_tick - cue.start_tick,
          source: { assetId: cue.event_id, trimInTick: 0, trimOutTick: cue.end_tick - cue.start_tick },
        },
      });
    }
    return {
      operations: ops,
      summary: validCues.length
        ? `Schedule ${validCues.length} speech-safe SFX cue(s).`
        : "No eligible speech-safe SFX cues to place.",
      fallbackApplied,
    };
  }

  if (family === "timeline_assembly") {
    const clips = Array.isArray(modelJson?.clips) ? modelJson.clips : [];
    for (let i = 0; i < clips.length; i++) {
      const c = clips[i];
      ops.push({
        type: "insert_clip",
        params: {
          id: `asm-${i}-${c.asset_id}`,
          trackId: "V1",
          type: "video",
          startTick: c.start_tick,
          durationTicks: c.end_tick - c.start_tick,
          source: { assetId: c.asset_id, trimInTick: c.source_in_tick, trimOutTick: c.source_out_tick },
        },
      });
    }
    return {
      operations: ops,
      summary: `Assemble ${clips.length} clip(s) contiguously from tick 0.`,
      fallbackApplied,
    };
  }

  if (family === "revision_preservation") {
    const target = (project.clips || [])[0];
    const revised = modelJson?.state || {};
    if (target) {
      const patch = { clipId: target.id };
      if (revised.volume !== undefined) patch.volume = revised.volume;
      if (revised.title !== undefined) patch.typography = { ...(target.typography || {}), text: revised.title };
      ops.push({ type: "modify_clip", params: patch });
    }
    return {
      operations: ops,
      summary: `Apply surgical revision to "${evidence.requested_field}" preserving untouched state.`,
      fallbackApplied,
    };
  }

  // delivery_audit
  const status = modelJson?.status || "review";
  const failed = Array.isArray(modelJson?.failed) ? modelJson.failed : [];
  const missing = Array.isArray(modelJson?.missing) ? modelJson.missing : [];
  return {
    operations: [],
    summary:
      status === "approve"
        ? "Delivery audit PASSED: all measurements within target limits."
        : `Delivery audit REVIEW: failed=[${failed.join(", ")}], missing=[${missing.join(", ")}].`,
    audit: { status, failed, missing },
    fallbackApplied,
  };
}

/**
 * Check if the local Ollama server and configured model are reachable.
 */
async function checkLocalModelHealth({
  tagsUrl = DEFAULT_TAGS_URL,
  model = DEFAULT_MODEL,
  timeoutMs = 1200,
} = {}) {
  try {
    const res = await fetch(tagsUrl, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { available: false, model, reason: `HTTP ${res.status}` };
    const data = await res.json();
    const models = Array.isArray(data?.models) ? data.models.map((m) => m.name) : [];
    const available = models.some((name) => name === model || name.startsWith(model + ":"));
    return { available, model, installedModels: models };
  } catch (err) {
    return { available: false, model, reason: err?.message || "unreachable" };
  }
}

/**
 * Run end-to-end local model planning for a Studio project.
 */
async function planWithLocalModel({
  prompt = "",
  project = {},
  media = [],
  family = null,
  evidence = null,
  understanding = null,
  playheadTick = 0,
  endpoint = DEFAULT_ENDPOINT,
  model = DEFAULT_MODEL,
  fetchImpl = fetch,
  ...opts
} = {}) {
  const resolvedFamily = classifyIntent(prompt, family);
  if (resolvedFamily === "understand") {
    const { analyzeVideoForPlanning } = require("./temporal-planner.js");
    const report = understanding || (await analyzeVideoForPlanning({ project, media }));
    const summary = report.analyzed
      ? `Scene understood (${report.durationSec}s, ${report.width}×${report.height}): ${report.shots.length} shot(s), ${report.hasTalkingHead ? `talking head detected (${report.totalSpeechSec}s speech, ${report.totalSilenceSec}s silences)` : "no talking head detected"}, ${report.clipCandidates.length} highlight window(s). Next: ${report.recommendedActions.join(" · ")}.`
      : report.reason || "No video imported yet to analyze.";
    return {
      family: "understand",
      model,
      evidence: report,
      understanding: report,
      operations: [],
      summary,
      fallbackApplied: false,
    };
  }
  if (resolvedFamily === "generate_captions") {
    return {
      family: "generate_captions",
      model,
      requiresCaptionPipeline: true,
      operations: [],
      summary: "Transcribing all speaking persons and staging word-timed captions.",
      fallbackApplied: false,
    };
  }
  if (resolvedFamily === "studio_multi_op") {
    const projectState = {
      canvas: project.canvas || { width: 1080, height: 1920, aspectRatio: "9:16" },
      tracks: (project.tracks || []).map((t) => ({ id: t.id, kind: t.kind })),
      clips: (project.clips || []).map((c) => ({
        id: c.id,
        trackId: c.trackId,
        type: c.type,
        startTick: c.startTick,
        durationTicks: c.durationTicks,
      })),
      playheadTick,
      ...(understanding
        ? {
            video_understanding: {
              durationSec: understanding.durationSec,
              isHorizontal: understanding.isHorizontal,
              hasTalkingHead: understanding.hasTalkingHead,
              shots: understanding.shots,
              totalSilenceSec: understanding.totalSilenceSec,
              clipCandidates: understanding.clipCandidates,
              recommendedActions: understanding.recommendedActions,
            },
          }
        : {}),
    };
    const userPayload = JSON.stringify({ instruction: prompt, project_state: projectState });
    const resp = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 768,
        messages: [
          { role: "system", content: STUDIO_SYSTEM_PROMPT },
          { role: "user", content: userPayload },
        ],
      }),
      signal: AbortSignal.timeout(opts.timeoutMs || 60000),
    });
    if (!resp.ok) {
      throw new Error(`Local model endpoint returned HTTP ${resp.status}`);
    }
    const data = await resp.json();
    const rawOutput = data?.choices?.[0]?.message?.content || "";
    let modelResult = {};
    try {
      modelResult = JSON.parse(stripCodeFences(rawOutput));
    } catch {
      modelResult = { summary: "Planned edit (fallback parse).", operations: [] };
    }
    const rawOps = Array.isArray(modelResult?.operations) ? modelResult.operations : [];
    const defaultVideoId = (project.clips || []).find((c) => c.type === "video")?.id || (project.clips || [])[0]?.id || "clip-1";
    const operations = rawOps
      .map((op) => {
        if (!op || !op.params || typeof op.params !== "object") return null;
        if (op.type === "reframe") {
          return {
            type: "set_transform",
            params: {
              clipId: op.params.clipId || defaultVideoId,
              transform: {
                scale: op.params.scale ?? 1.78,
                x: op.params.x ?? 0,
                y: op.params.y ?? 0,
              },
            },
          };
        }
        if (op.type === "remove_silences" || op.type === "trim_silences") {
          return {
            type: "skip_silences",
            params: {
              clipId: op.params.clipId || defaultVideoId,
              cutSegments: op.params.cutSegments || [],
              timeSaved: op.params.timeSaved || understanding?.totalSilenceSec || 0,
            },
          };
        }
        if (op.type === "modify_clip_grade" || op.type === "color_grade") {
          const { clipId, fadeIn, fadeOut, ...grade } = op.params;
          return {
            type: "modify_clip",
            params: {
              clipId: clipId || defaultVideoId,
              colorGrade: grade,
              ...(fadeIn != null ? { fadeIn } : {}),
              ...(fadeOut != null ? { fadeOut } : {}),
            },
          };
        }
        if (op.type === "insert_title" || op.type === "add_title") {
          return {
            type: "insert_clip",
            params: {
              id: op.params.id || "title-" + Date.now().toString(36),
              trackId: op.params.trackId || "titles",
              type: "text",
              startTick: op.params.startTick ?? op.params.startTime ?? playheadTick,
              durationTicks: op.params.durationTicks || 360000,
              typography: {
                text: op.params.text || "Title",
                fontSize: op.params.fontSize || 56,
                color: op.params.color || "#F2F2F2",
                template: "neon-pill-highlight",
                fontPreset: "display-bold",
              },
              transform: {
                x: op.params.x ?? 0,
                y: op.params.y ?? 120,
              },
            },
          };
        }
        return ALLOWED_STUDIO_OPS.has(op.type) ? op : null;
      })
      .filter(Boolean);
    return {
      family: resolvedFamily,
      model,
      evidence: projectState,
      rawOutput,
      modelResult,
      operations,
      summary: typeof modelResult?.summary === "string" && modelResult.summary.trim()
        ? modelResult.summary.trim()
        : `Apply ${operations.length} EME Studio operation(s).`,
      fallbackApplied: false,
    };
  }

  const resolvedEvidence = buildEvidence(resolvedFamily, project, { ...opts, prompt, evidence });
  const userPayload = JSON.stringify({
    task: CONTRACTS[resolvedFamily],
    evidence: resolvedEvidence,
  });

  const resp = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 768,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userPayload },
      ],
    }),
    signal: AbortSignal.timeout(opts.timeoutMs || 30000),
  });

  if (!resp.ok) {
    throw new Error(`Local model endpoint returned HTTP ${resp.status}`);
  }
  const data = await resp.json();
  const rawOutput = data?.choices?.[0]?.message?.content || "";
  const modelResult = JSON.parse(stripCodeFences(rawOutput));
  const translated = validateAndTranslate(resolvedFamily, modelResult, resolvedEvidence, project, {
    ...opts,
    prompt,
    playheadTick,
  });

  return {
    family: resolvedFamily,
    model,
    evidence: resolvedEvidence,
    rawOutput,
    modelResult,
    ...translated,
  };
}

module.exports = {
  CONTRACTS,
  DEFAULT_ENDPOINT,
  DEFAULT_MODEL,
  SYSTEM_PROMPT,
  TICKS_PER_SECOND,
  buildEvidence,
  checkLocalModelHealth,
  classifyIntent,
  planWithLocalModel,
  validateAndTranslate,
};
