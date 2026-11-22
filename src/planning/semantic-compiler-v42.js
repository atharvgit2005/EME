/**
 * EME Semantic Draft Compiler (v42 Core Integration)
 *
 * Implements deterministic semantic compilation for:
 * 1. Semantic Emphasis Targets -> Canonical 0-based word indices.
 * 2. Semantic Audio Ducking Intent -> Canonical EBU R128 audio envelopes.
 *
 * Core Invariants:
 * - Deterministic, bounded, fails closed on ambiguity or missing evidence.
 * - Zero model hallucination of timestamps or out-of-bounds indices.
 * - Preserves canonical eme.caption-plan.v3 and eme.tool-plan.v1 output contracts.
 */

'use strict';

const AudioEnvelope = require('../engine/audio-envelope.js');
const MutationGuards = require('../engine/mutation-guards.js');

const SMART_QUOTE_TRANS = {
  '\u2018': "'", '\u2019': "'", '\u201a': "'", '\u2032': "'",
  '\u201c': '"', '\u201d': '"', '\u201e': '"', '\u2033': '"',
  '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2013': '-', '\u2014': '-',
  '\u00a0': ' '
};

function normalizeString(s) {
  if (typeof s !== 'string') s = String(s || '');
  let res = s.normalize('NFKC');
  for (const [k, v] of Object.entries(SMART_QUOTE_TRANS)) {
    res = res.replaceAll(k, v);
  }
  return res;
}

function normalizeWordToken(tok) {
  let s = normalizeString(tok).trim();
  // Strip edge punctuation (non-word characters at start and end)
  s = s.replace(/^[\W_]+|[\W_]+$/gu, '');
  return s.toLowerCase();
}

function extractCueWords(cue) {
  if (Array.isArray(cue.words) && cue.words.length > 0) {
    return cue.words.map(w => typeof w === 'object' && w !== null ? (w.word || '') : String(w));
  }
  return normalizeString(cue.text || '').trim().split(/\s+/).filter(Boolean);
}

/**
 * Deterministically resolve semantic emphasis_targets [{text, occurrence}] -> 0-based cue word indices.
 */
function resolveEmphasisTargets(cue, targets) {
  const words = extractCueWords(cue);
  const normWords = words.map(normalizeWordToken);

  if (!Array.isArray(targets)) {
    return {
      ok: false,
      errorCode: 'INVALID_EMPHASIS_TARGET',
      error: 'emphasis_targets must be an array'
    };
  }

  if (targets.length === 0) {
    return { ok: true, resolved: [] };
  }

  const resolvedIndices = new Set();

  for (const item of targets) {
    if (!item || typeof item !== 'object') {
      return {
        ok: false,
        errorCode: 'INVALID_EMPHASIS_TARGET',
        error: 'Each emphasis target must be an object {text, occurrence}'
      };
    }

    const text = item.text;
    if (typeof text !== 'string' || !text.trim()) {
      return {
        ok: false,
        errorCode: 'INVALID_EMPHASIS_TARGET',
        error: 'Target text must be a non-empty string'
      };
    }

    const occurrence = item.occurrence !== undefined ? item.occurrence : 1;
    if (!Number.isInteger(occurrence) || occurrence < 1) {
      return {
        ok: false,
        errorCode: 'INVALID_EMPHASIS_TARGET',
        error: `Target occurrence must be an integer >= 1, got ${occurrence}`
      };
    }

    // Split target text into word tokens
    const targetWords = normalizeString(text).trim().split(/\s+/).filter(Boolean);
    const normTarget = targetWords.map(normalizeWordToken);
    const targetLen = normTarget.length;

    if (targetLen === 0) {
      return {
        ok: false,
        errorCode: 'INVALID_EMPHASIS_TARGET',
        error: 'Target text contains no valid tokens'
      };
    }

    // Match contiguous sequence in normWords
    let matchCount = 0;
    let matchedStart = -1;

    for (let i = 0; i <= normWords.length - targetLen; i++) {
      let isMatch = true;
      for (let j = 0; j < targetLen; j++) {
        if (normWords[i + j] !== normTarget[j]) {
          isMatch = false;
          break;
        }
      }
      if (isMatch) {
        matchCount++;
        if (matchCount === occurrence) {
          matchedStart = i;
          break;
        }
      }
    }

    if (matchedStart === -1) {
      return {
        ok: false,
        errorCode: 'EMPHASIS_TARGET_NOT_FOUND',
        error: `Target '${text}' (occurrence ${occurrence}) not found as contiguous sequence in [${words.join(', ')}]`
      };
    }

    for (let k = 0; k < targetLen; k++) {
      resolvedIndices.add(matchedStart + k);
    }
  }

  const sorted = Array.from(resolvedIndices).sort((a, b) => a - b);
  return { ok: true, resolved: sorted };
}

/**
 * Compile caption draft operations (emphasis_targets -> emphasis).
 */
function compileCaptionDraftPlan(project, draftPlan, options = {}) {
  const strict = options.strict !== false;
  if (!draftPlan || typeof draftPlan !== 'object') {
    return { ok: false, errorCode: 'INVALID_PLAN', error: 'Draft plan must be an object' };
  }

  const cueMap = new Map((project.cues || []).map(c => [c.id, c]));
  const compiledOps = [];

  for (const op of (draftPlan.operations || [])) {
    const opCopy = structuredClone(op);
    const cue = cueMap.get(opCopy.cue_id);
    if (!cue) {
      return { ok: false, errorCode: 'UNKNOWN_CUE', error: `Unknown cue_id: ${opCopy.cue_id}` };
    }

    let targetObj = null;
    if (opCopy.op === 'compose_cue' && typeof opCopy.design === 'object') {
      targetObj = opCopy.design;
    } else if (opCopy.op === 'patch_cue' && typeof opCopy.patch === 'object') {
      targetObj = opCopy.patch;
    }

    if (targetObj) {
      if (targetObj.emphasis_targets !== undefined) {
        const res = resolveEmphasisTargets(cue, targetObj.emphasis_targets);
        if (!res.ok) {
          return res;
        }
        delete targetObj.emphasis_targets;
        targetObj.emphasis = res.resolved;
      } else if (targetObj.emphasis !== undefined && strict) {
        return {
          ok: false,
          errorCode: 'RAW_EMPHASIS_FORBIDDEN',
          error: 'v42 draft contract requires emphasis_targets instead of raw emphasis indices'
        };
      }
    }

    compiledOps.push(opCopy);
  }

  const compiledPlan = structuredClone(draftPlan);
  compiledPlan.operations = compiledOps;
  return { ok: true, plan: compiledPlan };
}

/**
 * Compile semantic audio ducking operation into canonical set_audio_envelope.
 */
function compileAudioDuckingEnvelope(project, params) {
  if (!params || typeof params !== 'object') {
    return { ok: false, errorCode: 'INVALID_DUCK_PARAMS', error: 'Missing ducking parameters' };
  }

  const clipId = params.clipId;
  const clip = (project.clips || []).find(c => c.id === clipId);
  if (!clip) {
    return { ok: false, errorCode: 'CLIP_NOT_FOUND', error: `Audio clip ${clipId} not found` };
  }

  // Authoritative protection check
  try {
    MutationGuards.assertClipEditable(project, clip);
  } catch (err) {
    return { ok: false, errorCode: err.code || 'PROTECTED_CLIP', error: err.message };
  }

  const durationTicks = clip.durationTicks;
  if (!Number.isSafeInteger(durationTicks) || durationTicks <= 0) {
    return { ok: false, errorCode: 'INVALID_CLIP_DURATION', error: 'Target clip duration must be a positive integer' };
  }

  const TICKS_PER_SECOND = project.timebase?.ticksPerSecond || 120000;
  const msToTicks = ms => Math.round((ms / 1000) * TICKS_PER_SECOND);

  const attackTicks = Math.max(1, msToTicks(params.attackMs !== undefined ? params.attackMs : 200));
  const releaseTicks = Math.max(1, msToTicks(params.releaseMs !== undefined ? params.releaseMs : 300));

  let duckedVolume = 0.25; // default -12dB
  if (params.duckedVolume !== undefined) {
    duckedVolume = Number(params.duckedVolume);
  } else if (params.reductionDb !== undefined) {
    duckedVolume = Math.pow(10, -Math.abs(params.reductionDb) / 20);
  }
  duckedVolume = Math.max(0.0, Math.min(1.0, duckedVolume));

  // Extract authoritative speech intervals from project dialogue tracks
  const speechTrackId = params.speechTrackId;
  const targetStart = clip.startTick;
  const targetEnd = targetStart + durationTicks;

  const rawIntervals = [];
  for (const c of (project.clips || [])) {
    if (c.type !== 'audio' || c.id === clip.id) continue;
    const tid = c.trackId || '';
    const isSpeech = speechTrackId
      ? tid === speechTrackId
      : (tid.toLowerCase().includes('dialogue') || tid.toLowerCase().includes('speech') || tid.toLowerCase().includes('voice'));

    if (isSpeech && Number.isSafeInteger(c.startTick) && Number.isSafeInteger(c.durationTicks)) {
      const s = c.startTick;
      const e = s + c.durationTicks;
      // Overlap with target clip
      const ovStart = Math.max(targetStart, s);
      const ovEnd = Math.min(targetEnd, e);
      if (ovStart < ovEnd) {
        rawIntervals.push([ovStart - targetStart, ovEnd - targetStart]);
      }
    }
  }

  if (rawIntervals.length === 0) {
    return {
      ok: false,
      errorCode: 'MISSING_SPEECH_EVIDENCE',
      error: `No validated speech intervals overlap target clip "${clipId}"`
    };
  }

  // Sort and merge intervals
  rawIntervals.sort((a, b) => a[0] - b[0]);
  const mergedIntervals = [];
  const maxGapTicks = msToTicks(params.shortGapMs !== undefined ? params.shortGapMs : 400);

  let [curStart, curEnd] = rawIntervals[0];
  for (let i = 1; i < rawIntervals.length; i++) {
    const [nextStart, nextEnd] = rawIntervals[i];
    if (nextStart - curEnd <= maxGapTicks) {
      curEnd = Math.max(curEnd, nextEnd);
    } else {
      mergedIntervals.push([curStart, curEnd]);
      curStart = nextStart;
      curEnd = nextEnd;
    }
  }
  mergedIntervals.push([curStart, curEnd]);

  // Construct keyframes
  const keyframes = [];
  const addKf = (tick, vol) => {
    tick = Math.max(0, Math.min(durationTicks, Math.round(tick)));
    vol = Math.max(0.0, Math.min(2.0, Number(vol.toFixed(4))));
    const last = keyframes[keyframes.length - 1];
    if (last && last.offsetTick === tick) {
      last.volume = vol;
    } else if (!last || last.offsetTick < tick) {
      keyframes.push({ offsetTick: tick, volume: vol });
    }
  };

  // Initial keyframe at 0
  const firstInterval = mergedIntervals[0];
  if (firstInterval[0] === 0) {
    addKf(0, duckedVolume);
  } else {
    addKf(0, 1.0);
  }

  for (const [s, e] of mergedIntervals) {
    // Ramp down before speech starts
    const rampStart = Math.max(0, s - attackTicks);
    addKf(rampStart, 1.0);
    addKf(s, duckedVolume);
    // Hold during speech
    addKf(e, duckedVolume);
    // Ramp back up after speech
    const rampEnd = Math.min(durationTicks, e + releaseTicks);
    addKf(rampEnd, 1.0);
  }

  // Ensure terminal keyframe at durationTicks
  addKf(durationTicks, keyframes[keyframes.length - 1].volume);

  // Validate envelope strictly
  try {
    AudioEnvelope.validate(keyframes, durationTicks);
  } catch (err) {
    return { ok: false, errorCode: 'INVALID_AUDIO_ENVELOPE', error: err.message };
  }

  return {
    ok: true,
    operation: {
      type: 'set_audio_envelope',
      params: {
        clipId,
        volumeKeyframes: keyframes
      }
    }
  };
}

/**
 * Compile semantic tool draft plan (duck_audio_under_speech -> set_audio_envelope).
 */
function compileToolDraftPlan(project, draftPlan) {
  if (!draftPlan || typeof draftPlan !== 'object') {
    return { ok: false, errorCode: 'INVALID_PLAN', error: 'Draft plan must be an object' };
  }

  const compiledOps = [];
  for (const op of (draftPlan.operations || [])) {
    if (op.type === 'duck_audio_under_speech') {
      const res = compileAudioDuckingEnvelope(project, op.params);
      if (!res.ok) {
        return res;
      }
      compiledOps.push(res.operation);
    } else {
      compiledOps.push(structuredClone(op));
    }
  }

  const compiledPlan = structuredClone(draftPlan);
  compiledPlan.operations = compiledOps;
  return { ok: true, plan: compiledPlan };
}

module.exports = {
  normalizeWordToken,
  extractCueWords,
  resolveEmphasisTargets,
  compileCaptionDraftPlan,
  compileAudioDuckingEnvelope,
  compileToolDraftPlan
};
