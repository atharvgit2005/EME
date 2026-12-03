/**
 * Temporal-First Video Understanding & Clipping Engine (Phase 11)
 *
 * Analyzes imported video BEFORE planning edits:
 *  - Temporal shot boundaries (ffmpeg scene detection)
 *  - Speech & silence segments (ffmpeg silencedetect)
 *  - Talking-head / portrait subject awareness
 *  - Long-to-short highlight clip candidates
 */

const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { EnvironmentResolver } = require("../engine/environment.js");

const execFileAsync = promisify(execFile);
const TICKS_PER_SECOND = 120000;

async function detectSceneChanges(mediaPath, threshold = 0.32, timeoutMs = 45000) {
  const ffmpeg = EnvironmentResolver.resolveFfmpeg() || "ffmpeg";
  try {
    const { stderr } = await execFileAsync(
      ffmpeg,
      [
        "-v", "info",
        "-i", mediaPath,
        "-vf", `select='gt(scene,${threshold})',showinfo`,
        "-f", "null",
        "-",
      ],
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
    );
    const cuts = [0];
    const re = /pts_time:\s*([\d.]+)/g;
    let m;
    while ((m = re.exec(stderr)) !== null) {
      const t = Number(m[1]);
      if (Number.isFinite(t) && t - cuts[cuts.length - 1] >= 1.0) {
        cuts.push(Number(t.toFixed(3)));
      }
    }
    return cuts;
  } catch {
    return [0];
  }
}

async function detectSilencesAndSpeech(mediaPath, durationSec, noiseDb = -32, minDurSec = 0.45, timeoutMs = 45000) {
  const ffmpeg = EnvironmentResolver.resolveFfmpeg() || "ffmpeg";
  const silences = [];
  try {
    const { stderr } = await execFileAsync(
      ffmpeg,
      [
        "-v", "info",
        "-i", mediaPath,
        "-af", `silencedetect=noise=${noiseDb}dB:d=${minDurSec}`,
        "-f", "null",
        "-",
      ],
      { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
    );
    let currentStart = null;
    for (const line of stderr.split("\n")) {
      const sMatch = line.match(/silence_start:\s*([\d.]+)/);
      if (sMatch) {
        currentStart = Number(sMatch[1]);
        continue;
      }
      const eMatch = line.match(/silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/);
      if (eMatch) {
        const end = Number(eMatch[1]);
        const dur = Number(eMatch[2]);
        const start = currentStart !== null ? currentStart : Math.max(0, end - dur);
        silences.push({
          startSec: Number(start.toFixed(3)),
          endSec: Number(end.toFixed(3)),
          durationSec: Number(dur.toFixed(3)),
        });
        currentStart = null;
      }
    }
    if (currentStart !== null && durationSec > currentStart) {
      silences.push({
        startSec: Number(currentStart.toFixed(3)),
        endSec: Number(durationSec.toFixed(3)),
        durationSec: Number((durationSec - currentStart).toFixed(3)),
      });
    }
  } catch {
    // fallback: no silences detected
  }

  const speechSegments = [];
  let cursor = 0;
  for (const s of silences) {
    if (s.startSec - cursor >= 0.35) {
      speechSegments.push({
        startSec: Number(cursor.toFixed(3)),
        endSec: Number(s.startSec.toFixed(3)),
        durationSec: Number((s.startSec - cursor).toFixed(3)),
      });
    }
    cursor = Math.max(cursor, s.endSec);
  }
  if (durationSec - cursor >= 0.35) {
    speechSegments.push({
      startSec: Number(cursor.toFixed(3)),
      endSec: Number(durationSec.toFixed(3)),
      durationSec: Number((durationSec - cursor).toFixed(3)),
    });
  }

  const totalSilenceSec = Number(silences.reduce((acc, s) => acc + s.durationSec, 0).toFixed(2));
  const totalSpeechSec = Number(speechSegments.reduce((acc, s) => acc + s.durationSec, 0).toFixed(2));
  return { silences, speechSegments, totalSilenceSec, totalSpeechSec };
}

function buildClipCandidates({ durationSec, shots, speechSegments, targetClipSec = 25 }) {
  if (!durationSec || durationSec <= 0) return [];
  if (durationSec <= 40) {
    return [
      {
        id: "clip-candidate-1",
        startSec: 0,
        endSec: Number(durationSec.toFixed(3)),
        durationSec: Number(durationSec.toFixed(3)),
        speechRatio: speechSegments.length
          ? Number((speechSegments.reduce((a, s) => a + s.durationSec, 0) / durationSec).toFixed(2))
          : 0,
        reason: "Full short-form reel window",
      },
    ];
  }

  const candidates = [];
  const windowSec = Math.min(targetClipSec, durationSec);
  const stepSec = Math.max(10, Math.floor(windowSec * 0.75));
  for (let start = 0; start + 12 <= durationSec; start += stepSec) {
    // Snap start to nearest speech segment start within 2s
    const nearSpeech = speechSegments.find((s) => Math.abs(s.startSec - start) <= 2.0);
    const snappedStart = nearSpeech ? nearSpeech.startSec : start;
    const rawEnd = Math.min(durationSec, snappedStart + windowSec);
    const nearShot = shots.find((t) => t > snappedStart + 12 && Math.abs(t - rawEnd) <= 2.5);
    const snappedEnd = nearShot ? nearShot : rawEnd;

    const speechOverlap = speechSegments.reduce((acc, s) => {
      const ov = Math.max(0, Math.min(snappedEnd, s.endSec) - Math.max(snappedStart, s.startSec));
      return acc + ov;
    }, 0);
    const dur = Math.max(0.1, snappedEnd - snappedStart);
    candidates.push({
      id: `clip-candidate-${candidates.length + 1}`,
      startSec: Number(snappedStart.toFixed(3)),
      endSec: Number(snappedEnd.toFixed(3)),
      durationSec: Number(dur.toFixed(3)),
      speechRatio: Number((speechOverlap / dur).toFixed(2)),
      reason: nearSpeech ? "Speech-aligned highlight window" : "Temporal scene window",
    });
  }
  candidates.sort((a, b) => b.speechRatio - a.speechRatio);
  return candidates.slice(0, 3);
}

async function analyzeVideoForPlanning({ project = {}, media = [] } = {}) {
  const videoClip = (project.clips || []).find((c) => c.type === "video") || null;
  const videoMedia =
    media.find((m) => m.id === videoClip?.source?.assetId) ||
    media.find((m) => m.type === "video") ||
    null;

  if (!videoMedia || !videoMedia.path) {
    return {
      analyzed: false,
      reason: "No video media found in project.",
      shots: [],
      silences: [],
      speechSegments: [],
      hasTalkingHead: false,
      clipCandidates: [],
    };
  }

  const durationSec = Number(videoMedia.duration || (project.timebase?.durationTicks || 0) / TICKS_PER_SECOND || 15);
  const [shots, audioProfile] = await Promise.all([
    detectSceneChanges(videoMedia.path),
    videoMedia.hasAudio !== false
      ? detectSilencesAndSpeech(videoMedia.path, durationSec)
      : Promise.resolve({ silences: [], speechSegments: [], totalSilenceSec: 0, totalSpeechSec: 0 }),
  ]);

  const portrait = videoMedia.portraitAnalysis || {};
  const hasTalkingHead =
    Boolean(portrait.defaultSubjectId) ||
    (audioProfile.totalSpeechSec >= 2.0 && audioProfile.speechSegments.length >= 1);

  const srcW = videoMedia.width || 1920;
  const srcH = videoMedia.height || 1080;
  const isHorizontal = srcW > srcH;
  const clipCandidates = buildClipCandidates({
    durationSec,
    shots,
    speechSegments: audioProfile.speechSegments,
  });

  return {
    analyzed: true,
    mediaId: videoMedia.id,
    mediaName: videoMedia.name,
    width: srcW,
    height: srcH,
    isHorizontal,
    durationSec: Number(durationSec.toFixed(3)),
    hasAudio: videoMedia.hasAudio !== false,
    hasTalkingHead,
    portraitSubjectId: portrait.defaultSubjectId || null,
    shots,
    silences: audioProfile.silences,
    speechSegments: audioProfile.speechSegments,
    totalSilenceSec: audioProfile.totalSilenceSec,
    totalSpeechSec: audioProfile.totalSpeechSec,
    clipCandidates,
    recommendedActions: [
      isHorizontal ? "Reframe 16:9 to 9:16 vertical Reels canvas" : "Preserve 9:16 vertical framing",
      audioProfile.totalSilenceSec >= 1.0 ? `Trim ${audioProfile.totalSilenceSec}s of dead-air silences` : "Tight pacing (minimal dead air)",
      hasTalkingHead ? "Add curated template captions in face-safe zone + dialogue audio cleanup" : "Add visual hook title + color grade",
      durationSec > 45 ? `Extract ${clipCandidates.length} highlight short-form clip(s)` : "Single-reel sequence",
    ],
  };
}

module.exports = {
  TICKS_PER_SECOND,
  analyzeVideoForPlanning,
  buildClipCandidates,
  detectSceneChanges,
  detectSilencesAndSpeech,
};
