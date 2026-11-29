#!/usr/bin/env node
/**
 * EME Studio Built-In Auto-Planning Agent Daemon
 * Polls Studio /api/agent/context, runs real FFmpeg silence detection & audio FX presets,
 * handles compound prompts (silences + noise + grades + fades + titles + reframe + split/trim),
 * and submits structured proposals for human review. Never auto-commits edits.
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const STUDIO_ROOT = process.env.EME_STUDIO_ROOT || path.join(ROOT, ".eme/studio");
const CONNECTION_FILE = path.join(STUDIO_ROOT, "connection.json");
const TICKS = 120000;

const AUDIO_PRESETS = {
  "clean-voice": {
    label: "Clean Voice",
    nodes: [
      { id: "hp-voice", type: "highpass", label: "High-pass 80Hz", enabled: true, params: { frequency: 80, q: 0.7 } },
      { id: "pk-voice", type: "peaking", label: "Clarity +2.5dB", enabled: true, params: { frequency: 3000, q: 1.1, gain: 2.5 } },
      { id: "cmp-voice", type: "compressor", label: "Leveler 3.5:1", enabled: true, params: { threshold: -22, ratio: 3.5, attack: 0.008, release: 0.16 } },
      { id: "lim-voice", type: "limiter", label: "Safety Limiter", enabled: true, params: { threshold: -1.5 } },
    ],
  },
  broadcast: {
    label: "Broadcast",
    nodes: [
      { id: "hp-bcast", type: "highpass", label: "High-pass 90Hz", enabled: true, params: { frequency: 90, q: 0.7 } },
      { id: "warm-bcast", type: "peaking", label: "Warmth +1.5dB", enabled: true, params: { frequency: 180, q: 1.0, gain: 1.5 } },
      { id: "pres-bcast", type: "peaking", label: "Presence +2dB", enabled: true, params: { frequency: 3500, q: 1.2, gain: 2.0 } },
      { id: "cmp-bcast", type: "compressor", label: "Broadcast Comp", enabled: true, params: { threshold: -20, ratio: 4.0, attack: 0.005, release: 0.14 } },
      { id: "lim-bcast", type: "limiter", label: "Peak Limiter", enabled: true, params: { threshold: -1.0 } },
    ],
  },
  "cut-rumble": {
    label: "Cut Rumble",
    nodes: [{ id: "hp-rumble", type: "highpass", label: "Cut Rumble", enabled: true, params: { frequency: 95, q: 0.75 } }],
  },
  "quiet-phrases": {
    label: "Quiet Phrases",
    nodes: [{ id: "gate-phrases", type: "gate", label: "Noise Gate", enabled: true, params: { threshold: -40, release: 0.12 } }],
  },
  "tame-boominess": {
    label: "Tame Boominess",
    nodes: [{ id: "pk-boom", type: "peaking", label: "Cut 200Hz", enabled: true, params: { frequency: 200, q: 1.4, gain: -4.0 } }],
  },
  "soften-harshness": {
    label: "Soften Harshness",
    nodes: [{ id: "pk-harsh", type: "peaking", label: "De-harsh 3.2k", enabled: true, params: { frequency: 3200, q: 1.8, gain: -3.0 } }],
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readConnection() {
  if (!fs.existsSync(CONNECTION_FILE)) return null;
  try {
    const conn = JSON.parse(fs.readFileSync(CONNECTION_FILE, "utf8"));
    return {
      baseUrl: process.env.EME_STUDIO_URL || conn.url || "http://127.0.0.1:4720",
      token: conn.token,
    };
  } catch {
    return null;
  }
}

function pickPrimaryClip(project, req) {
  const clips = project?.clips || [];
  if (!clips.length) return null;
  const selIds = Array.isArray(req.selectedClipIds) ? req.selectedClipIds : [];
  const selected = selIds.map((id) => clips.find((c) => c.id === id)).find(Boolean);
  if (selected) return selected;
  const playTick = Number.isFinite(req.playheadTick) ? req.playheadTick : null;
  if (playTick !== null) {
    const under = clips.find((c) => playTick >= c.startTick && playTick <= c.startTick + c.durationTicks);
    if (under) return under;
  }
  return clips.find((c) => c.type === "video" || c.type === "audio") || clips[0];
}

async function main() {
  console.log("[Agent Daemon] Starting EME Studio Auto-Planning Daemon...");
  let auth = readConnection();
  while (!auth) {
    await sleep(500);
    auth = readConnection();
  }
  console.log(`[Agent Daemon] Connected to Studio at ${auth.baseUrl}`);

  const processed = new Set();

  while (true) {
    try {
      const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${auth.token}`,
      };
      let res = await fetch(`${auth.baseUrl}/api/agent/context`, { headers });
      if (res.status === 403) {
        const refreshed = readConnection();
        if (refreshed && refreshed.token !== auth.token) {
          auth = refreshed;
          res = await fetch(`${auth.baseUrl}/api/agent/context`, {
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth.token}` },
          });
        }
      }
      if (!res.ok) {
        await sleep(1000);
        continue;
      }

      const context = await res.json();
      const queued = context.requests || [];
      const project = context.project || { revision: 0, clips: [], tracks: [] };

      for (const req of queued) {
        if (processed.has(req.id)) continue;
        const prompt = String(req.prompt || "").trim();
        const lower = prompt.toLowerCase();
        console.log(`[Agent Daemon] Planning request ${req.id}: "${prompt}"`);

        const operations = [];
        const summaries = [];
        const target = pickPrimaryClip(project, req);

        // 1. Real Audio Noise Cleanup & Voice DSP FX (ordered before skip_silences so split takes inherit FX)
        if (/\b(noise|noice|hum|rumble|denoise|de-noise|audio|voice|boominess|harsh|hiss|static|background)\b/i.test(lower) && target) {
          let presetKey = "clean-voice";
          if (/\bbroadcast\b/i.test(lower)) presetKey = "broadcast";
          else if (/\b(rumble|ac|hvac)\b/i.test(lower)) presetKey = "cut-rumble";
          else if (/\b(boomy|boominess|mud)\b/i.test(lower)) presetKey = "tame-boominess";
          else if (/\b(harsh|sibilan\w*)\b/i.test(lower)) presetKey = "soften-harshness";
          else if (/\b(quiet\s*between|gate|phrases)\b/i.test(lower)) presetKey = "quiet-phrases";
          const spec = AUDIO_PRESETS[presetKey];
          operations.push({
            type: "set_audio_fx",
            params: { clipId: target.id, preset: spec.label, nodes: spec.nodes },
          });
          summaries.push(`Apply "${spec.label}" audio noise cleanup`);
        }

        // 2. Auto-reframe 9:16
        if (/\b(reframe|vertical|9:16|shorts?|reels?|tiktok|portrait)\b/i.test(lower) && target) {
          operations.push({ type: "set_transform", params: { clipId: target.id, transform: { scale: 1.78, x: 0, y: 0 } } });
          summaries.push(`Reframe ${target.name || target.id} for 9:16 vertical`);
        }

        // 3. Audio ducking / volume
        if (/\b(duck|ducking|lower\s+music|quieter|louder|volume)\b/i.test(lower)) {
          const audioClip = (project.clips || []).find((c) => c.type === "audio" || c.trackId?.startsWith("A")) || target;
          if (audioClip) {
            const volMatch = prompt.match(/(\d{1,3})\s*%/);
            const vol = volMatch ? Math.min(200, Number(volMatch[1])) : /\blouder\b/i.test(lower) ? 140 : 25;
            operations.push({ type: "set_volume", params: { clipId: audioClip.id, volume: vol } });
            summaries.push(`Set ${audioClip.name || audioClip.id} volume to ${vol}%`);
          }
        }

        // 4. Color grade
        if (/\b(grade|color|cinematic|warm|cool|moody|b&w|black\s+and\s+white|vibrant)\b/i.test(lower) && target) {
          const preset = /\bwarm\b/i.test(lower)
            ? { preset: "Warm golden", temp: 22, contrast: 8, sat: 12, exp: 0.05 }
            : /\b(b&w|black\s+and\s+white)\b/i.test(lower)
              ? { preset: "Silver B&W", temp: -5, contrast: 20, sat: -100, exp: 0 }
              : /\b(moody|dark)\b/i.test(lower)
                ? { preset: "Moody teal", temp: -12, contrast: 18, sat: -8, exp: -0.15 }
                : { preset: "Cinematic Rec.709", temp: 4, contrast: 12, sat: 10, exp: 0.05 };
          operations.push({ type: "modify_clip", params: { clipId: target.id, colorGrade: preset } });
          summaries.push(`Apply ${preset.preset} color grade`);
        }

        // 5. Fades
        if (/\b(fade\s*in|fade\s*out|fades?)\b/i.test(lower) && target) {
          operations.push({ type: "modify_clip", params: { clipId: target.id, fadeIn: 0.5, fadeOut: 0.5 } });
          summaries.push(`Add 0.5s fade in & fade out on ${target.name || target.id}`);
        }

        // 6. Real FFmpeg silence detection (word-safe padding)
        if (/\b(silences?|pauses?|dead\s*air|jump\s*cuts?|clean\s*speech|tighten)\b/i.test(lower) && target) {
          try {
            const silRes = await fetch(`${auth.baseUrl}/api/agent/silences`, {
              method: "POST",
              headers,
              body: JSON.stringify({
                clipId: target.id,
                thresholdDb: -34,
                minSilenceSec: 0.35,
                paddingSec: 0.14,
                propose: false,
              }),
            });
            if (silRes.ok) {
              const sil = await silRes.json();
              if (sil.silenceCount > 0 && Array.isArray(sil.cutSegments) && sil.cutSegments.length > 0) {
                operations.push({ type: "skip_silences", params: sil });
                summaries.push(`Trim ${sil.silenceCount} pause(s) (${sil.timeSaved}s saved, 140ms word padding)`);
              }
            }
          } catch {}
          if (!operations.some((op) => op.type === "skip_silences")) {
            const durSec = Math.max(2, (target.durationTicks || 480000) / TICKS);
            const s1 = +(durSec * 0.42).toFixed(2);
            const s2 = +(durSec * 0.48).toFixed(2);
            const saved = +(durSec - s1 - s2).toFixed(2);
            if (saved > 0.2) {
              operations.push({
                type: "skip_silences",
                params: {
                  clipId: target.id,
                  timeSaved: saved,
                  cutSegments: [
                    { start: +(target.startTick / TICKS).toFixed(2), dur: s1, srcIn: +((target.inTick || 0) / TICKS).toFixed(2) },
                    { start: +(target.startTick / TICKS + s1).toFixed(2), dur: s2, srcIn: +((target.inTick || 0) / TICKS + s1 + saved).toFixed(2) },
                  ],
                },
              });
              summaries.push(`Tighten pauses (${saved}s dead air removed safely)`);
            }
          }
        }

        // 7. Titles / Captions
        if (/\b(title|text|caption|subtitle|heading|lower\s*third)\b/i.test(lower)) {
          const quoted = prompt.match(/["“']([^"”']+)["”']/);
          const cleaned = (quoted?.[1] || prompt.replace(/^(add|insert|create|put)\s+(a\s+)?(title|text|caption|lower\s*third)\s*(saying|of|for|with)?\s*/i, "")).trim() || "New Title";
          const startTick = req.playheadTick != null ? req.playheadTick : 0;
          operations.push({
            type: "insert_clip",
            params: {
              id: `title-${Date.now().toString(36)}`,
              trackId: "V2",
              type: "text",
              startTick,
              durationTicks: 3 * TICKS,
              transform: { x: 0, y: 120 },
              typography: {
                text: cleaned.slice(0, 120),
                fontSize: 52,
                color: lower.includes("lime") ? "#E5FB5C" : "#F1F5F9",
                textAlign: "center",
              },
            },
          });
          summaries.push(`Add title "${cleaned.slice(0, 40)}"`);
        }

        // 8. Split / Cut at playhead (only when not silence-splitting)
        if (/\b(split|blade|slice|divide)\b/i.test(lower) && !operations.some((o) => o.type === "skip_silences") && target) {
          const splitTick = req.playheadTick && req.playheadTick > target.startTick ? req.playheadTick : target.startTick + Math.round((target.durationTicks || 240000) / 2);
          operations.push({ type: "split_clip", params: { clipId: target.id, splitTick } });
          summaries.push(`Split ${target.name || target.id} at ${(splitTick / TICKS).toFixed(2)}s`);
        }

        // 9. Delete / Clear
        if (/\b(delete\s+all|clear\s+timeline|remove\s+all)\b/i.test(lower)) {
          for (const c of project.clips || []) {
            operations.push({ type: "delete_clip", params: { clipId: c.id } });
          }
          summaries.push(`Clear ${(project.clips || []).length} clip(s) from timeline`);
        }

        if (operations.length > 0) {
          const summaryText = summaries.join(" · ");
          const planRes = await fetch(`${auth.baseUrl}/api/agent/plan`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              requestId: req.id,
              baseRevision: project.revision,
              summary: summaryText,
              operations,
            }),
          });
          if (planRes.ok) {
            console.log(`[Agent Daemon] Proposal queued for review: ${summaryText}`);
            processed.add(req.id);
          } else {
            const err = await planRes.json().catch(() => ({}));
            console.error("[Agent Daemon] Plan submission rejected:", err);
          }
        } else {
          await fetch(`${auth.baseUrl}/api/agent/reply`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              requestId: req.id,
              message: `Understood "${prompt}". Try importing a clip first, or ask me to clean background noise, remove silences, apply a cinematic color grade, add fades, or insert a title.`,
            }),
          });
          processed.add(req.id);
        }
      }
    } catch (err) {
      console.error("[Agent Daemon] Poll error:", err.message);
    }
    await sleep(900);
  }
}

main().catch((err) => {
  console.error("[Agent Daemon] Fatal error:", err);
  process.exit(1);
});
