/**
 * Editing Mechanics Engine (EME) - Atomic Operation Executor
 *
 * Implements the atomic, versioned editing-operation catalog strictly conforming
 * to schema/eme-project.v1.schema.json.
 * Guarantees zero partial mutation on validation failure.
 */

const { ProjectManager } = require('./project.js');
const AnimationCurves = require('./animation-curves.js');
const MutationGuards = require('./mutation-guards.js');
const AudioEnvelope = require('./audio-envelope.js');
const { MediaTime, TICKS_PER_SECOND } = require('./time.js');
const { validateColorGrade } = require('./color-grade.js');
const { resolveCertifiedLut, isCertifiedLutId, isSentinelId } = require('./lut-registry.js');

class OperationExecutor {
  /**
   * Execute an operation against a project state atomically.
   */
  static execute(project, operation) {
    if (!operation || typeof operation !== 'object' || !operation.type) {
      return {
        success: false,
        error: 'Operation must be an object with a "type" property',
        errorCode: 'INVALID_ENVELOPE',
        project
      };
    }

    // 1. Validate expected base revision if provided (concurrency & mutation safety)
    if (operation.expectedBaseRevision !== undefined && project && project.revision !== undefined) {
      if (project.revision !== operation.expectedBaseRevision) {
        return {
          success: false,
          error: `Stale project revision: expected base revision ${operation.expectedBaseRevision}, but project is currently at revision ${project.revision}`,
          errorCode: 'STALE_REVISION',
          details: {
            expected: operation.expectedBaseRevision,
            actual: project.revision
          },
          project
        };
      }
    }

    const opParams = (operation.params !== undefined && operation.params !== null) ? operation.params : operation;

    // 2. Structural Sharing / Path-Copying Clone (PERF-G3-03)
    // Avoid full-tree deep cloning: share unmodified references while isolating mutated paths
    const candidate = this._prepareCandidate(project, operation, opParams);

    let affectedIds = [];
    let inverseOp = null;
    let diagnostics = null;
    try {
      MutationGuards.preflight(project, operation, opParams);
      switch (operation.type) {
        case 'reframe_portrait': {
          const planned = require('../creative/portrait-edit.js').planPortraitEdit(candidate, opParams);
          if (planned.decision !== 'edit') return { success: true, revision: project.revision, affectedIds: [], project, diagnostics: planned.diagnostics, decision: planned.decision };
          for (const clipId of planned.affectedIds) this._opTrimClip(candidate, { clipId, durationTicks: planned.durationTicks, trimInTick: planned.trimInTick, trimOutTick: planned.trimOutTick }, { replaceReframing: clipId === planned.clipId });
          const clip = candidate.clips.find(c => c.id === planned.clipId);
          clip.properties = { ...clip.properties, reframing: planned.reframing };
          if (planned.projectDurationTicks !== null) candidate.timebase.durationTicks = planned.projectDurationTicks;
          affectedIds = planned.affectedIds;
          diagnostics = planned.diagnostics;
          break;
        }
        case 'restore_project_history': {
          const snapshot = opParams.snapshot;
          if (!snapshot || snapshot.id !== candidate.id) {
            const error = new Error('History restoration requires the same project identity');
            error.code = 'INVALID_HISTORY_SNAPSHOT';
            throw error;
          }
          const validation = ProjectManager.validateProject(snapshot);
          if (!validation.valid) throw new Error(validation.errors.join('; '));
          for (const key of Object.keys(candidate)) delete candidate[key];
          for (const [key, value] of Object.entries(structuredClone(snapshot))) {
            Object.defineProperty(candidate, key, { value, enumerable: true, writable: true, configurable: true });
          }
          affectedIds = (candidate.clips || []).map(clip => clip.id);
          break;
        }
        case 'set_project_duration': {
          const duration = opParams.durationTicks;
          if (!Number.isSafeInteger(duration) || duration <= 0) throw new Error('Project duration must be a positive integer number of ticks');
          if ((candidate.clips || []).some(clip => clip.startTick + clip.durationTicks > duration)) throw new Error('Trim clips before shortening the project duration');
          candidate.timebase.durationTicks = duration;
          affectedIds = [candidate.id];
          break;
        }
        case 'create_project': {
          const res = this._opCreateProject(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'add_asset': {
          const res = this._opAddAsset(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'add_track': {
          const res = this._opAddTrack(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'remove_track': {
          const res = this._opRemoveTrack(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'insert_clip': {
          const res = this._opInsertClip(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'trim_clip': {
          const res = this._opTrimClip(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'move_clips':
        case 'delete_clips':
        case 'duplicate_clips': {
          const res=require('./clip-batch.js').apply(candidate,operation.type,opParams);affectedIds=res.affectedIds;break;
        }
        case 'move_clip': {
          const res = this._opMoveClip(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'split_clips': {
          const res=require('./clip-split').apply(candidate,opParams,this);affectedIds=res.affectedIds;break;
        }
        case 'split_clip': {
          const res = this._opSplitClip(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'animate_property': {
          const res = this._opAnimateProperty(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'remove_animation': {
          const res = this._opRemoveAnimation(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'set_layer_mask':
        case 'remove_layer_mask': {
          const clip = this._animationClip(candidate, opParams.clipId);
          if (!['video','graphic','text'].includes(clip.type)) throw Object.assign(new Error('Masks require a visual clip'), {code:'VISUAL_MASK_ONLY'});
          if ((candidate.clips || []).some(c => c.properties?.subject_safe || c.properties?.face_safe?.required))
            throw Object.assign(new Error('Replan verified scene placement before changing layer masks'), {code:'REVALIDATE_SAFE_LAYOUT_REQUIRED'});
          if (operation.type === 'set_layer_mask') {
            const mask = require('./layer-mask.js').validateMask(opParams.mask);
            clip.properties = {...clip.properties, layer_mask: mask};
          } else {
            if (!clip.properties?.layer_mask) throw Object.assign(new Error('Clip has no layer mask'), {code:'MASK_NOT_FOUND'});
            delete clip.properties.layer_mask;
            candidate.animations=(candidate.animations||[]).filter(a=>a.clipId!==clip.id||!require('./layer-mask.js').isMaskProperty(a.property));
          }
          affectedIds = [clip.id];
          break;
        }
        case 'create_overlap_transition': {
          const res=this._opCreateOverlapTransition(candidate,opParams);affectedIds=res.affectedIds;break;
        }
        case 'set_transition':
        case 'remove_transition':
        case 'set_clip_fades': {
          const res=this._opVisualTransition(candidate,operation.type,opParams);
          affectedIds=res.affectedIds;
          break;
        }
        case 'set_clip_effect':
        case 'remove_clip_effect': {
          const res=this._opSetClipEffect(candidate,operation.type,opParams);affectedIds=res.affectedIds;break;
        }
        case 'apply_effect': {
          const res = this._opApplyEffect(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'set_audio_envelope': {
          const res = this._opSetAudioEnvelope(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'delete_clip': {
          const res = this._opDeleteClip(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'ripple_delete': {
          const res = this._opRippleDelete(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'group_layers':
        case 'ungroup_layers':
        case 'set_group_transform': {
          const res = this._opLayerGroup(candidate, operation.type, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'reorder_tracks': {
          const res = this._opReorderTracks(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'modify_clip': {
          const res = this._opModifyClip(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'update_keyframe': {
          const res = this._opUpdateKeyframe(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'ripple_trim': {
          const res = this._opRippleTrim(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'slip_clip': {
          const res = this._opSlipClip(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'slide_clip': {
          const res = this._opSlideClip(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'set_track_state': {
          const res = this._opSetTrackState(candidate, opParams);
          affectedIds = res.affectedIds;
          break;
        }
        case 'attach_color_grade': {
          const res = this._opAttachColorGrade(candidate, opParams, operation);
          affectedIds = res.affectedIds;
          inverseOp = res.inverse;
          break;
        }
        case 'adjust_color_params': {
          const res = this._opAdjustColorParams(candidate, opParams, operation);
          affectedIds = res.affectedIds;
          inverseOp = res.inverse;
          break;
        }
        case 'remove_color_grade': {
          const res = this._opRemoveColorGrade(candidate, opParams, operation);
          affectedIds = res.affectedIds;
          inverseOp = res.inverse;
          break;
        }
        case 'invalidate_and_regenerate_sidecar': {
          const res = this._opInvalidateAndRegenerateSidecar(candidate, opParams, operation);
          affectedIds = res.affectedIds;
          inverseOp = res.inverse;
          break;
        }
        default:
          return {
            success: false,
            error: `Unsupported or unknown operation type: "${operation.type}"`,
            errorCode: 'UNSUPPORTED_OPERATION',
            project
          };
      }
      MutationGuards.postflight(project, candidate, operation);
    } catch (err) {
      return {
        success: false,
        error: err.message,
        errorCode: err.code || 'OPERATION_FAILED',
        project
      };
    }

    // 2. Validate candidate state against schema & semantic invariants (for canonical projects)
    if (candidate && (candidate.schemaVersion || candidate.timebase)) {
      const validation = ProjectManager.validateProject(candidate);
      if (!validation.valid) {
        return {
          success: false,
          error: `Operation produced invalid project state:\n${validation.errors.join('; ')}`,
          errorCode: 'VALIDATION_FAILED',
          details: validation.errors,
          project
        };
      }
    }

    // 3. Atomically commit and increment revision
    const nextRevision = (project && Number.isInteger(project.revision)) ? project.revision + 1 : 0;
    if(!Number.isSafeInteger(nextRevision))return{success:false,error:'Project revision exceeds the exact integer range',errorCode:'REVISION_OVERFLOW',project};
    candidate.revision = nextRevision;

    const opId = operation.id || (operation.params && operation.params.id) || `OP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return {
      success: true,
      revision: candidate.revision,
      affectedIds,
      inverse: inverseOp,
      operationId: opId,
      ...(diagnostics ? { diagnostics } : {}),
      project: candidate
    };
  }

  static assertClipEditable(project, clipOrId) { return MutationGuards.assertClipEditable(project, clipOrId); }

  // --- Internal operation handlers ---

  /**
   * Structural Sharing & Path-Copying Candidate Preparation (PERF-G3-03).
   * Shares references for unmodified collections while isolating mutated paths,
   * guaranteeing zero accidental mutation and sub-millisecond timeline operations.
   */
  static _shallowCloneClip(c) {
    if (!c || typeof c !== 'object') return c;
    const cloned = { ...c };
    if (c.source) cloned.source = { ...c.source };
    if (c.properties) {
      cloned.properties = { ...c.properties };
      if (c.properties.reframing) {
        cloned.properties.reframing = { ...c.properties.reframing };
        if (c.properties.reframing.source_frame_range) {
          cloned.properties.reframing.source_frame_range = { ...c.properties.reframing.source_frame_range };
        }
      }
    }
    if (c.transform) cloned.transform = { ...c.transform };
    if (c.style) cloned.style = { ...c.style };
    if (Array.isArray(c.effects)) cloned.effects = c.effects.map(e => ({ ...e, parameters: e.parameters ? { ...e.parameters } : {} }));
    if (c.audio) {
      cloned.audio = { ...c.audio };
      if (Array.isArray(c.audio.volumeEnvelope)) {
        cloned.audio.volumeEnvelope = c.audio.volumeEnvelope.map(pt => ({ ...pt }));
      }
    }
    if (c.metadata) cloned.metadata = { ...c.metadata };
    if (c.typography) cloned.typography = { ...c.typography };
    return cloned;
  }

  static _prepareCandidate(project, operation, opParams) {
    if (!project || operation.type === 'create_project') return {};
    if (operation.type === 'restore_project_history') {
      return structuredClone(project);
    }

    const candidate = {
      ...project,
      assets: Array.isArray(project.assets) ? project.assets.map(a => ({ ...a })) : [],
      tracks: Array.isArray(project.tracks) ? project.tracks.map(t => ({ ...t })) : [],
      animations: Array.isArray(project.animations) ? project.animations.map(a => ({
        ...a,
        keyframes: Array.isArray(a.keyframes) ? a.keyframes.map(k => ({ ...k })) : []
      })) : [],
      clips: Array.isArray(project.clips) ? project.clips.map(c => this._shallowCloneClip(c)) : []
    };
    if (project.timebase) candidate.timebase = { ...project.timebase };
    if (project.canvas) candidate.canvas = { ...project.canvas };
    if (project.metadata) candidate.metadata = { ...project.metadata };
    if (Array.isArray(project.layerGroups)) {
      candidate.layerGroups = project.layerGroups.map(g => ({ ...g, clipIds: Array.isArray(g.clipIds) ? [...g.clipIds] : [] }));
    }

    return candidate;
  }

  static _opCreateProject(candidate, params = {}) {
    const canvas = params.canvas || {};
    const timebase = params.timebase || {};

    const width = canvas.width || params.width || 1080;
    const height = canvas.height || params.height || 1920;
    const aspectRatio = canvas.aspectRatio || params.aspectRatio || `${width}:${height}`;
    const backgroundColor = canvas.backgroundColor || params.backgroundColor || '#0a0a0d';

    const fps = MediaTime.normalizeFps(timebase.fps || params.fps || { numerator: 60, denominator: 1 });
    const durationTicks = timebase.durationTicks !== undefined ? timebase.durationTicks : (params.durationTicks !== undefined ? params.durationTicks : 360000);
    const title = params.title || 'Untitled EME Project';
    const id = params.id || `proj-${Date.now()}`;

    for(const key of Object.keys(candidate))delete candidate[key];
    Object.assign(candidate, {
      id,
      schemaVersion: '1.0.0',
      revision: 0,
      title,
      canvas: {
        width,
        height,
        aspectRatio,
        backgroundColor
      },
      timebase: {
        fps,
        ticksPerSecond: TICKS_PER_SECOND,
        durationTicks,
        endpointConvention: 'half-open'
      },
      assets: [],
      tracks: [],
      clips: [],
      animations: []
    });

    return { affectedIds: [id] };
  }

  static _opAddAsset(candidate, params = {}) {
    const src = params.src || params.uri;
    if (!params.id || !params.type || !src) {
      const err = new Error('add_asset requires id, type, and src/uri');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }
    candidate.assets = candidate.assets || [];
    if (candidate.assets.some(a => a.id === params.id)) {
      const err = new Error(`Asset ID already exists: "${params.id}"`);
      err.code = 'DUPLICATE_ID';
      throw err;
    }
    const asset = {
      id: params.id,
      type: params.type,
      src: src,
      metadata: params.metadata || {}
    };
    if (params.sha256) {
      asset.sha256 = params.sha256;
    }
    candidate.assets.push(asset);
    return { affectedIds: [params.id] };
  }

  static _opAddTrack(candidate, params = {}) {
    const kind = params.kind || params.type;
    if (typeof params.id !== 'string' || !params.id.trim() || !['visual', 'audio'].includes(kind)) {
      const err = new Error('add_track requires id and kind (visual|audio)');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }
    candidate.tracks = candidate.tracks || [];
    if (candidate.tracks.some(t => t.id === params.id)) {
      const err = new Error(`Track ID already exists: "${params.id}"`);
      err.code = 'DUPLICATE_ID';
      throw err;
    }
    if (params.name !== undefined && (typeof params.name !== 'string' || !params.name.trim() || params.name.trim().length > 100)) throw Object.assign(new Error('Track name must be 1–100 characters'), {code:'INVALID_ARGUMENT'});
    const track = {
      id: params.id,
      name: params.name?.trim() || params.id,
      kind: kind,
      zIndex: params.zIndex !== undefined ? params.zIndex : candidate.tracks.length,
      muted: !!params.muted,
      locked: !!params.locked
    };
    candidate.tracks.push(track);
    return { affectedIds: [params.id] };
  }

  static _opRemoveTrack(candidate, params = {}) {
    const track = (candidate.tracks || []).find(t => t.id === params.trackId);
    if (!track) throw Object.assign(new Error('Track not found'), {code:'TRACK_NOT_FOUND'});
    this._assertTrackNotLocked(candidate, track.id);
    if ((candidate.clips || []).some(c => c.trackId === track.id)) throw Object.assign(new Error('Only empty tracks can be removed; move or delete their clips first'), {code:'TRACK_NOT_EMPTY'});
    candidate.tracks = candidate.tracks.filter(t => t.id !== track.id);
    return {affectedIds:[track.id]};
  }

  static _opInsertClip(candidate, params = {}) {
    const p = params.clip || params;
    if (!p.id || !p.trackId || !p.type) {
      const err = new Error('insert_clip requires id, trackId, and type');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }
    params = p;
    candidate.clips = candidate.clips || [];
    candidate.tracks = candidate.tracks || [];

    const track = candidate.tracks.find(t => t.id === params.trackId);
    if (!track) {
      const err = new Error(`Target track "${params.trackId}" does not exist`);
      err.code = 'TRACK_NOT_FOUND';
      throw err;
    }
    if (track.locked) {
      const err = new Error(`Cannot modify locked track "${track.id}"`);
      err.code = 'TRACK_LOCKED';
      throw err;
    }

    if (candidate.clips.some(c => c.id === params.id)) {
      const err = new Error(`Clip ID already exists: "${params.id}"`);
      err.code = 'DUPLICATE_ID';
      throw err;
    }

    // Track type validation
    if (track.kind === 'visual' && params.type === 'audio') {
      const err = new Error(`Cannot place audio clip "${params.id}" on visual track "${track.id}"`);
      err.code = 'TRACK_TYPE_MISMATCH';
      throw err;
    }
    if (track.kind === 'audio' && params.type !== 'audio') {
      const err = new Error(`Cannot place visual clip "${params.id}" on audio track "${track.id}"`);
      err.code = 'TRACK_TYPE_MISMATCH';
      throw err;
    }

    const startTick = params.startTick !== undefined ? params.startTick : 0;
    const durationTicks = params.durationTicks !== undefined ? params.durationTicks : 120000;

    if (durationTicks <= 0) {
      const err = new Error(`Clip durationTicks must be > 0. Got: ${durationTicks}`);
      err.code = 'INVALID_DURATION';
      throw err;
    }

    // Check collision on track
    for (const c of candidate.clips) {
      if (c.trackId === track.id) {
        if (MediaTime.intervalsOverlap(startTick, durationTicks, c.startTick, c.durationTicks)) {
          const err = new Error(`Track collision: clip "${params.id}" overlaps with existing clip "${c.id}" on track "${track.id}"`);
          err.code = 'TRACK_COLLISION';
          throw err;
        }
      }
    }

    const clip = {
      id: params.id,
      trackId: params.trackId,
      type: params.type,
      startTick,
      durationTicks
    };

    if (params.source) clip.source = params.source;
    if (params.transform) clip.transform = params.transform;
    if (params.typography) clip.typography = params.typography;
    if (params.effects) clip.effects = params.effects;
    if (params.audio) clip.audio = params.audio;
    if (params.properties) clip.properties = params.properties;
    if (params.metadata) clip.metadata = params.metadata;

    candidate.clips.push(clip);
    return { affectedIds: [params.id] };
  }

  static _opTrimClip(candidate, params = {}, { replaceReframing = false } = {}) {
    const { clipId, trimInTick, trimOutTick } = params;
    if (!clipId) {
      const err = new Error('trim_clip requires clipId');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }
    const clip = (candidate.clips || []).find(c => c.id === clipId);
    if (!clip) {
      const err = new Error(`Clip "${clipId}" not found`);
      err.code = 'CLIP_NOT_FOUND';
      throw err;
    }
    this._assertTrackNotLocked(candidate, clip.trackId);

    const newStartTick = params.newStartTick !== undefined ? params.newStartTick : params.startTick;
    const newDurationTicks = params.newDurationTicks !== undefined ? params.newDurationTicks : params.durationTicks;

    if (newDurationTicks !== undefined && newDurationTicks <= 0) {
      const err = new Error(`newDurationTicks must be > 0. Got: ${newDurationTicks}`);
      err.code = 'INVALID_DURATION';
      throw err;
    }
    if (newStartTick !== undefined && newStartTick < 0) {
      const err = new Error(`newStartTick must be >= 0. Got: ${newStartTick}`);
      err.code = 'INVALID_START_TICK';
      throw err;
    }

    const targetStart = newStartTick !== undefined ? newStartTick : clip.startTick;
    const targetDuration = newDurationTicks !== undefined ? newDurationTicks : clip.durationTicks;
    if (!Number.isSafeInteger(targetStart) || targetStart < 0 || !Number.isSafeInteger(targetDuration) || targetDuration <= 0 || !Number.isSafeInteger(targetStart + targetDuration)) {
      throw Object.assign(new Error('Trim requires nonnegative safe integer start and positive safe integer duration'), { code: 'INVALID_ARGUMENT' });
    }
    const originalSourceClip = structuredClone(clip);
    // Animation offsets are clip-local. A timeline trim preserves the motion at
    // each remaining absolute timeline time; a source-only slip does not retime it.
    const slicedAnimations = targetStart !== clip.startTick || targetDuration !== clip.durationTicks
      ? this._sliceClipAnimations(candidate, clip, targetStart - clip.startTick, targetDuration, clipId)
      : null;

    const slicedAudio=targetStart!==clip.startTick||targetDuration!==clip.durationTicks?this._sliceAudioEnvelope(clip,targetStart-clip.startTick,targetDuration):null;
    const slicedFades=require('./transitions').sliceFades(candidate,clip,targetStart-clip.startTick,targetDuration);

    // Collision check against other clips on the same track if position or duration changed
    if (newStartTick !== undefined || newDurationTicks !== undefined) {
      for (const c of candidate.clips || []) {
        if (c.id !== clipId && c.trackId === clip.trackId) {
          if (MediaTime.intervalsOverlap(targetStart, targetDuration, c.startTick, c.durationTicks)) {
            const err = new Error(`Track collision: clip "${clipId}" trimmed to [${targetStart}, ${targetStart + targetDuration}) overlaps with clip "${c.id}"`);
            err.code = 'TRACK_COLLISION';
            throw err;
          }
        }
      }
      clip.startTick = targetStart;
      clip.durationTicks = targetDuration;
    }

    if (['video', 'audio'].includes(clip.type) && originalSourceClip.source?.assetId) {
      const sourceIn = trimInTick ?? originalSourceClip.source.trimInTick ?? 0;
      const sourceOut = trimOutTick ?? originalSourceClip.source.trimOutTick ?? (sourceIn + originalSourceClip.durationTicks);
      require('./source-window').validateWindow(candidate, originalSourceClip, sourceIn, sourceOut);
      if (!Number.isSafeInteger(sourceIn + targetDuration) || sourceIn + targetDuration > sourceOut) {
        throw Object.assign(new Error('Trim duration exceeds its explicit source window; provide a matching source out-point within available media'), { code: 'SOURCE_RANGE_OUT_OF_BOUNDS' });
      }
    }

    if (trimInTick !== undefined || trimOutTick !== undefined) {
      clip.source = clip.source || {};
      const nextIn = trimInTick !== undefined ? trimInTick : (clip.source.trimInTick || 0);
      const nextOut = trimOutTick !== undefined ? trimOutTick : (clip.source.trimOutTick !== undefined ? clip.source.trimOutTick : clip.durationTicks);

      if (nextIn < 0 || (nextOut !== undefined && nextOut <= nextIn)) {
        const err = new Error(`Invalid trim range: [${nextIn}, ${nextOut}). trimOutTick must be > trimInTick and trimInTick >= 0.`);
        err.code = 'INVALID_TRIM_RANGE';
        throw err;
      }

      if (trimInTick !== undefined) clip.source.trimInTick = trimInTick;
      if (trimOutTick !== undefined) clip.source.trimOutTick = trimOutTick;
    }

    if(!replaceReframing)require('./source-frame-binding').rebind(candidate,originalSourceClip,clip);
    if(slicedAudio)clip.audio.volumeEnvelope=slicedAudio;
    if(slicedFades)clip.properties.opacity_fades=slicedFades;
    if (slicedAnimations) candidate.animations = (candidate.animations || []).filter(a => a.clipId !== clipId).concat(slicedAnimations);
    this._updateProjectDuration(candidate);
    return { affectedIds: [clipId] };
  }

  static _opMoveClip(candidate, params = {}) {
    const { clipId, targetTrackId } = params;
    const targetTick = params.targetTick !== undefined ? params.targetTick : params.newStartTick;
    if (!clipId || targetTick === undefined) {
      const err = new Error('move_clip requires clipId and targetTick');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }
    const clip = (candidate.clips || []).find(c => c.id === clipId);
    if (!clip) {
      const err = new Error(`Clip "${clipId}" not found`);
      err.code = 'CLIP_NOT_FOUND';
      throw err;
    }
    this._assertTrackNotLocked(candidate, clip.trackId);

    const newTrackId = targetTrackId || clip.trackId;
    const newTrack = (candidate.tracks || []).find(t => t.id === newTrackId);
    if (!newTrack) {
      const err = new Error(`Target track "${newTrackId}" not found`);
      err.code = 'TRACK_NOT_FOUND';
      throw err;
    }
    this._assertTrackNotLocked(candidate, newTrackId);
    if((clip.type==='audio')!==(newTrack.kind==='audio'))throw Object.assign(new Error('Clip and destination track kinds must match'),{code:'TRACK_TYPE_MISMATCH'});

    // Check collision on destination track
    for (const c of candidate.clips) {
      if (c.id !== clipId && c.trackId === newTrackId) {
        if (MediaTime.intervalsOverlap(targetTick, clip.durationTicks, c.startTick, c.durationTicks)) {
          const err = new Error(`Collision at target position [${targetTick}, ${targetTick + clip.durationTicks}) with clip "${c.id}"`);
          err.code = 'TRACK_COLLISION';
          throw err;
        }
      }
    }

    clip.startTick = targetTick;
    clip.trackId = newTrackId;
    return { affectedIds: [clipId] };
  }

  static _opSplitClip(candidate, params = {}, internal = {}) {
    const { clipId, splitTick } = params;
    if (!clipId || splitTick === undefined) {
      const err = new Error('split_clip requires clipId and splitTick');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }
    const newClipId = params.newClipId || `${clipId}_split_${Date.now()}`;
    const clip = (candidate.clips || []).find(c => c.id === clipId);
    if (!clip) {
      const err = new Error(`Clip "${clipId}" not found`);
      err.code = 'CLIP_NOT_FOUND';
      throw err;
    }
    this._assertTrackNotLocked(candidate, clip.trackId);

    if(!Number.isSafeInteger(splitTick))throw Object.assign(new Error('Split tick must be a safe integer'),{code:'INVALID_ARGUMENT'});
    const originalClip=structuredClone(clip);
    if (splitTick <= clip.startTick || splitTick >= clip.startTick + clip.durationTicks) {
      const err = new Error(`splitTick ${splitTick} must be strictly within clip bounds (${clip.startTick}, ${clip.startTick + clip.durationTicks})`);
      err.code = 'SPLIT_OUT_OF_BOUNDS';
      throw err;
    }

    if (candidate.clips.some(c => c.id === newClipId)) {
      const err = new Error(`New clip ID already exists: "${newClipId}"`);
      err.code = 'DUPLICATE_ID';
      throw err;
    }

    const captionUpdates=internal.compound?[]:require('./clip-split').singlePreflight(candidate,clip,splitTick);
    const firstDuration = splitTick - clip.startTick;
    const secondDuration = clip.durationTicks - firstDuration;
    const leftAnimations = this._sliceClipAnimations(candidate, clip, 0, firstDuration, clipId);
    const rightAnimations = this._sliceClipAnimations(candidate, clip, firstDuration, secondDuration, newClipId);

    // Create second clip by cloning first
    const secondClip = structuredClone(clip);
    secondClip.id = newClipId;
    secondClip.startTick = splitTick;
    secondClip.durationTicks = secondDuration;

    // A missing trim-in means source zero, including on source-only imports.
    if (clip.source?.assetId && ['video','audio'].includes(clip.type)) {
      const sourceIn=clip.source.trimInTick??0,sourceOut=clip.source.trimOutTick??sourceIn+clip.durationTicks;
      require('./source-window').validateWindow(candidate,originalClip,sourceIn,sourceIn+firstDuration);
      require('./source-window').validateWindow(candidate,originalClip,sourceIn+firstDuration,sourceOut);
      clip.source={...clip.source,trimInTick:sourceIn,trimOutTick:sourceIn+firstDuration};
      secondClip.source={...secondClip.source,trimInTick:sourceIn+firstDuration,trimOutTick:sourceOut};
    }

    if(clip.type==='audio'&&clip.audio?.volumeEnvelope?.length){
      secondClip.audio.volumeEnvelope=this._sliceAudioEnvelope(clip,firstDuration,secondDuration);
      clip.audio.volumeEnvelope=this._sliceAudioEnvelope(clip,0,firstDuration);
    }

    const leftFades=require('./transitions').sliceFades(candidate,originalClip,0,firstDuration),rightFades=require('./transitions').sliceFades(candidate,originalClip,firstDuration,secondDuration);
    if(leftFades)clip.properties.opacity_fades=leftFades;
    if(rightFades)secondClip.properties.opacity_fades=rightFades;

    // Shrink first clip
    clip.durationTicks = firstDuration;

    require('./source-frame-binding').rebind(candidate,originalClip,clip);
    require('./source-frame-binding').rebind(candidate,originalClip,secondClip);
    candidate.clips.push(secondClip);
    require('./clip-split').rebindCaptions(candidate,captionUpdates,newClipId);
    for(const group of candidate.layerGroups||[])if(group.clipIds.includes(clipId))group.clipIds.push(newClipId);
    candidate.animations = (candidate.animations || []).filter(a => a.clipId !== clipId).concat(leftAnimations, rightAnimations);
    return { affectedIds: [clipId, newClipId, ...captionUpdates] };
  }

  static _sliceAudioEnvelope(clip,offset,duration) {
    if(clip.type!=='audio'||!clip.audio?.volumeEnvelope?.length)return null;
    AudioEnvelope.validate(clip.audio.volumeEnvelope,clip.durationTicks);
    return AudioEnvelope.slice(clip.audio.volumeEnvelope,offset,duration);
  }

  static _sliceClipAnimations(candidate, clip, offset, duration, resultClipId) {
    const tracks = (candidate.animations || []).filter(a => a.clipId === clip.id);
    if (!tracks.length) return [];
    this._animationClip(candidate, clip.id);
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(duration) || duration <= 0) {
      throw Object.assign(new Error('Animated trim requires integer ticks and a positive duration'), { code: 'INVALID_KEYFRAME_TIME' });
    }
    const seen = new Set();
    return tracks.map(track => {
      if (seen.has(track.property) || !['transform.x', 'transform.y', 'transform.opacity', 'transform.scale', 'transform.scaleX', 'transform.scaleY', 'transform.rotation',...require('./layer-mask.js').ANIMATION_PROPERTIES].includes(track.property) ||
          !Array.isArray(track.keyframes) || track.keyframes.some(k => !AnimationCurves.nativeEasing(k.easing))) {
        throw Object.assign(new Error('Retiming requires unique supported transform or mask animation channels'), { code: 'UNSUPPORTED_ANIMATION_SLICE' });
      }
      seen.add(track.property);
      this._assertMaskAnimationSafe(candidate,track.property);
      this._validateAnimationKeyframes(clip, track.property, track.keyframes);
      return { ...track, clipId: resultClipId, keyframes: AnimationCurves.sliceChannel(track.keyframes, offset, duration) };
    });
  }

  static _opAnimateProperty(candidate, params = {}) {
    const { clipId, property, keyframes } = params;
    if (!clipId || !property || !Array.isArray(keyframes)) {
      const err = new Error('animate_property requires clipId, property, and keyframes array');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }
    const clip = this._animationClip(candidate, clipId);
    this._assertMaskAnimationSafe(candidate,property);

    // Validate keyframes format and bounds
    const formattedKfs = keyframes.map(kf => {
      const offset = kf.offsetTick !== undefined ? kf.offsetTick : kf.tickOffset;
      if (offset < 0 || offset > clip.durationTicks) {
        const err = new Error(`Keyframe offset ${offset} outside clip bounds [0, ${clip.durationTicks}]`);
        err.code = 'KEYFRAME_OUT_OF_BOUNDS';
        throw err;
      }
      return {
        offsetTick: offset,
        value: kf.value,
        easing: kf.easing || 'linear',
        ...(kf.easingDomain !== undefined ? { easingDomain: structuredClone(kf.easingDomain) } : {})
      };
    });
    this._validateAnimationKeyframes(clip, property, formattedKfs);

    candidate.animations = candidate.animations || [];
    let track = candidate.animations.find(a => a.clipId === clipId && a.property === property);
    if (!track) {
      track = { clipId, property, keyframes: [] };
      candidate.animations.push(track);
    }
    track.keyframes = formattedKfs;

    return { affectedIds: [clipId] };
  }

  static _animationClip(candidate, clipId) {
    const clip = (candidate.clips || []).find(c => c.id === clipId);
    if (!clip) throw Object.assign(new Error(`Clip "${clipId}" not found`), { code: 'CLIP_NOT_FOUND' });
    this._assertTrackNotLocked(candidate, clip.trackId);
    if (clip.properties?.subject_safe || clip.properties?.face_safe?.required ||
        (clip.type !== 'text' && (candidate.clips || []).some(c=>c.properties?.subject_safe || c.properties?.face_safe?.required))) {
      throw Object.assign(new Error('Animation requires replanning the verified scene placement'), { code: 'REVALIDATE_SAFE_LAYOUT_REQUIRED' });
    }
    if (clip.metadata?.protected || clip.metadata?.editable === false) {
      throw Object.assign(new Error('Protected clip cannot be modified'), { code: 'PROTECTED_CLIP' });
    }
    return clip;
  }

  static _assertMaskAnimationSafe(candidate,property) {
    if(require('./layer-mask.js').isMaskProperty(property)&&(candidate.clips||[]).some(c=>c.properties?.subject_safe||c.properties?.face_safe?.required))
      throw Object.assign(new Error('Replan verified scene placement before changing animated layer masks'),{code:'REVALIDATE_SAFE_LAYOUT_REQUIRED'});
  }

  static _validateAnimationKeyframes(clip, property, keyframes) {
    if (typeof property !== 'string' || !property || !keyframes.length) {
      throw Object.assign(new Error('Animation requires a property and at least one keyframe; use remove_animation to remove a channel'), { code: 'INVALID_ARGUMENT' });
    }
    if(require('./layer-mask.js').isMaskProperty(property)){
      if(!['video','graphic','text'].includes(clip.type))throw Object.assign(new Error('Animated masks require a visual clip'),{code:'VISUAL_MASK_ONLY'});
      require('./layer-mask.js').validateAnimation(clip.properties?.layer_mask,property,keyframes,clip.durationTicks);
    }
    AnimationCurves.validateKeyframes(keyframes, clip.durationTicks);
    let previous = -1;
    for (const kf of keyframes) {
      if (!Number.isSafeInteger(kf.offsetTick) || kf.offsetTick < 0 || kf.offsetTick > clip.durationTicks || kf.offsetTick <= previous) {
        throw Object.assign(new Error('Animation keyframes must have unique, increasing integer offsets within the clip duration'), { code: 'INVALID_KEYFRAME_TIME' });
      }
      if (typeof kf.value !== 'number' || !Number.isFinite(kf.value) ||
          (['opacity', 'transform.opacity'].includes(property) && (kf.value < 0 || kf.value > 1)) ||
          (['transform.scale','transform.scaleX','transform.scaleY'].includes(property) && kf.value <= 0)) {
        throw Object.assign(new Error('Animation values must be finite numbers; opacity must be between 0 and 1 and scale must be positive'), { code: 'INVALID_KEYFRAME_VALUE' });
      }
      previous = kf.offsetTick;
    }
  }

  static _opRemoveAnimation(candidate, params = {}) {
    const { clipId, property } = params;
    if (!clipId || typeof property !== 'string' || !property) {
      throw Object.assign(new Error('remove_animation requires clipId and property'), { code: 'INVALID_ARGUMENT' });
    }
    this._animationClip(candidate, clipId);
    const index = (candidate.animations || []).findIndex(a => a.clipId === clipId && a.property === property);
    if (index < 0) throw Object.assign(new Error(`No animation track found for clip "${clipId}" and property "${property}"`), { code: 'ANIMATION_NOT_FOUND' });
    candidate.animations.splice(index, 1);
    return { affectedIds: [clipId] };
  }

  static _opSetClipEffect(candidate,type,params={}) {
    const allowed=type==='set_clip_effect'?['clipId','effectType','parameters']:['clipId','effectType'];
    if(Object.keys(params).length!==allowed.length||allowed.some(k=>!Object.hasOwn(params,k)))throw Object.assign(new Error('Exact clip effect fields are required'),{code:'INVALID_ARGUMENT'});
    const {clipId,effectType}=params;
    if(!['invert','brightness','contrast','blur'].includes(effectType))throw Object.assign(new Error('Editable effects are invert, brightness, contrast and Gaussian blur'),{code:'UNSUPPORTED_EFFECT'});
    const clip=this._animationClip(candidate,clipId);
    if(!['video','graphic','text'].includes(clip.type))throw Object.assign(new Error('Select a visual clip'),{code:'VISUAL_EFFECT_ONLY'});
    if(type==='set_clip_effect'){
      const p=params.parameters,fields=effectType==='invert'?[]:[effectType==='blur'?'radius':'factor'];
      if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).length!==fields.length||fields.some(k=>!Object.hasOwn(p,k)))throw Object.assign(new Error('Invalid effect parameters'),{code:'INVALID_ARGUMENT'});
      if(effectType==='blur'){if(!Number.isFinite(p.radius)||p.radius<0||p.radius>64)throw Object.assign(new Error('Blur radius must be between 0 and 64 project pixels'),{code:'INVALID_EFFECT_RADIUS'});}
      else if(effectType!=='invert'&&(!Number.isFinite(p.factor)||p.factor<0||p.factor>4))throw Object.assign(new Error('Effect factor must be between 0 and 4'),{code:'INVALID_EFFECT_FACTOR'});
      const effect={type:effectType,parameters:structuredClone(p)},first=(clip.effects||[]).findIndex(e=>e.type===effectType);
      clip.effects=(clip.effects||[]).flatMap((e,i)=>e.type!==effectType?[e]:i===first?[effect]:[]);
      if(first===-1)clip.effects.push(effect);
    }else clip.effects=(clip.effects||[]).filter(e=>e.type!==effectType);
    return{affectedIds:[clipId]};
  }

  static _opApplyEffect(candidate, params = {}) {
    const { clipId, effect } = params;
    if (!clipId || !effect || !effect.type) {
      const err = new Error('apply_effect requires clipId and effect object with type');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }
    const clip = (candidate.clips || []).find(c => c.id === clipId);
    if (!clip) {
      const err = new Error(`Clip "${clipId}" not found`);
      err.code = 'CLIP_NOT_FOUND';
      throw err;
    }

    clip.effects = clip.effects || [];
    clip.effects.push({
      type: effect.type,
      parameters: effect.parameters || {}
    });
    return { affectedIds: [clipId] };
  }

  static _opSetAudioEnvelope(candidate, params = {}) {
    const { clipId, volumeKeyframes } = params;
    if (!clipId || !Array.isArray(volumeKeyframes)) {
      const err = new Error('set_audio_envelope requires clipId and volumeKeyframes array');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }
    const clip = (candidate.clips || []).find(c => c.id === clipId);
    if (!clip) {
      const err = new Error(`Clip "${clipId}" not found`);
      err.code = 'CLIP_NOT_FOUND';
      throw err;
    }
    if (clip.type !== 'audio') {
      const err = new Error(`Cannot set audio envelope on non-audio clip "${clipId}" of type "${clip.type}"`);
      err.code = 'CLIP_TYPE_MISMATCH';
      throw err;
    }

    this._assertTrackNotLocked(candidate,clip.trackId);
    if(clip.metadata?.protected||clip.metadata?.editable===false)throw Object.assign(new Error('Protected audio clip cannot be modified'),{code:'PROTECTED_CLIP'});
    const formattedEnvelope=volumeKeyframes.map(kf=>({offsetTick:kf.offsetTick??kf.tickOffset,volume:kf.volume??kf.gain}));
    for(const point of formattedEnvelope){
      if(point.offsetTick<0||point.offsetTick>clip.durationTicks)throw Object.assign(new Error('Audio keyframe outside clip bounds'),{code:'KEYFRAME_OUT_OF_BOUNDS'});
      if(point.volume<0||point.volume>2)throw Object.assign(new Error('Audio gain outside valid range 0–2'),{code:'INVALID_GAIN'});
    }
    AudioEnvelope.validate(formattedEnvelope,clip.durationTicks);

    clip.audio = clip.audio || { volume: 1.0 };
    clip.audio.volumeEnvelope = formattedEnvelope;
    return { affectedIds: [clipId] };
  }

  static _opDeleteClip(candidate, params = {}) {
    const { clipId } = params;
    if (!clipId) {
      const err = new Error('delete_clip requires clipId');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }
    const clipIdx = (candidate.clips || []).findIndex(c => c.id === clipId);
    if (clipIdx === -1) {
      const err = new Error(`Clip "${clipId}" not found`);
      err.code = 'CLIP_NOT_FOUND';
      throw err;
    }

    if((candidate.layerGroups||[]).some(g=>g.clipIds.includes(clipId)))throw Object.assign(new Error('Ungroup this clip before deleting it'),{code:'GROUP_MEMBER_DELETE_REQUIRES_UNGROUP'});
    const clip = candidate.clips[clipIdx];
    this._assertTrackNotLocked(candidate, clip.trackId);
    if (clip.metadata?.protected || clip.metadata?.editable === false) {
      throw Object.assign(new Error('Protected clip cannot be deleted'), { code: 'PROTECTED_CLIP' });
    }

    // Remove clip
    candidate.clips.splice(clipIdx, 1);

    // Remove associated animations
    if (Array.isArray(candidate.animations)) {
      candidate.animations = candidate.animations.filter(a => a.clipId !== clipId);
    }

    return { affectedIds: [clipId] };
  }

  static _opRippleDelete(candidate, params = {}) {
    const { clipId } = params;
    if (!clipId) {
      const err = new Error('ripple_delete requires clipId');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }
    const clipIdx = (candidate.clips || []).findIndex(c => c.id === clipId);
    if (clipIdx === -1) {
      const err = new Error(`Clip "${clipId}" not found`);
      err.code = 'CLIP_NOT_FOUND';
      throw err;
    }

    if((candidate.layerGroups||[]).some(g=>g.clipIds.includes(clipId)))throw Object.assign(new Error('Ungroup this clip before ripple deleting it'),{code:'GROUP_MEMBER_DELETE_REQUIRES_UNGROUP'});
    const targetClip = candidate.clips[clipIdx];
    this._assertTrackNotLocked(candidate, targetClip.trackId);
    const { trackId, startTick, durationTicks } = targetClip;
    const clipEndTick = startTick + durationTicks;

    // Remove the clip
    candidate.clips.splice(clipIdx, 1);

    // Remove associated animations
    if (Array.isArray(candidate.animations)) {
      candidate.animations = candidate.animations.filter(a => a.clipId !== clipId);
    }

    // Shift all subsequent clips on the same track left by durationTicks
    const affected = [clipId];
    for (const c of candidate.clips) {
      if (c.trackId === trackId && c.startTick >= clipEndTick) {
        c.startTick -= durationTicks;
        affected.push(c.id);
      }
    }

    return { affectedIds: affected };
  }

  static _opCreateOverlapTransition(candidate,params={}) {
    const Transitions=require('./transitions.js'),AudioEnvelope=require('./audio-envelope.js');
    const outgoing=this._animationClip(candidate,params.clipId),incoming=this._animationClip(candidate,params.targetClipId),length=params.durationTicks;
    const reject=message=>{throw Object.assign(new Error(message),{code:'INVALID_OVERLAP_TRANSITION'});};
    if(typeof params.crossfadeAudio!=='boolean')reject('Declare whether linked source audio should crossfade');
    if(outgoing.type!=='video'||incoming.type!=='video'||outgoing===incoming||incoming.startTick!==outgoing.startTick+outgoing.durationTicks)reject('Create overlap requires two adjacent video clips in outgoing/incoming order');
    if(!Transitions.frameAligned(candidate,length)||length<=0||length>Math.min(outgoing.durationTicks,incoming.durationTicks)||length>=outgoing.durationTicks)reject('Choose a frame-aligned overlap shorter than the outgoing clip and no longer than the incoming clip');
    if(candidate.clips.some(c=>c.type==='video'&&c!==outgoing&&c!==incoming&&c.startTick+c.durationTicks>incoming.startTick))reject('Automatic overlap currently supports the final adjacent video pair only; later footage must be moved explicitly');
    if((outgoing.effects||[]).some(Transitions.isDissolve))reject('Remove the outgoing dissolve before creating another overlap');
    const guard=c=>{this._assertTrackNotLocked(candidate,c.trackId);if(c.metadata?.protected||c.metadata?.editable===false)reject('Unlock and unprotect every linked layer before creating an overlap');};
    const frame=Math.ceil(120000*candidate.timebase.fps.denominator/candidate.timebase.fps.numerator);
    const audioFor=video=>{
      const ids=new Set(video.metadata?.linkedAudioClipIds||[]);
      for(const c of candidate.clips)if(c.type==='audio'&&c.source?.assetId===video.source?.assetId+'-audio'&&c.startTick===video.startTick&&(c.source?.trimInTick||0)===(video.source?.trimInTick||0))ids.add(c.id);
      const linked=[...ids].map(id=>candidate.clips.find(c=>c.id===id));
      if(linked.some(c=>!c||c.type!=='audio'||c.startTick!==video.startTick||(c.source?.trimInTick||0)!==(video.source?.trimInTick||0)||Math.abs(c.durationTicks-video.durationTicks)>frame))reject('Linked source audio must align with its video before creating overlap');
      for(const c of linked)guard(c);return linked;
    };
    const outgoingAudio=audioFor(outgoing),incomingAudio=audioFor(incoming),captions=candidate.clips.filter(c=>c.metadata?.captionSourceClipId===incoming.id);
    for(const c of [outgoing,incoming,...captions])guard(c);
    if((candidate.layerGroups||[]).some(g=>g.clipIds.includes(outgoing.id)||g.clipIds.includes(incoming.id)))reject('Ungroup the video pair before creating overlap');
    const lower=candidate.tracks.find(t=>t.id===outgoing.trackId),newZ=lower.zIndex+1;
    const shifted=candidate.tracks.filter(t=>t.kind==='visual'&&t.zIndex>=newZ);for(const track of shifted){this._assertTrackNotLocked(candidate,track.id);if(candidate.clips.some(c=>c.trackId===track.id&&(c.metadata?.protected||c.metadata?.editable===false)))reject('A protected upper track prevents inserting the incoming layer');}
    if(new Set(candidate.tracks.filter(t=>t.kind==='visual').map(t=>t.zIndex)).size!==candidate.tracks.filter(t=>t.kind==='visual').length)reject('Resolve duplicate visual track order before creating overlap');
    for(const track of shifted)track.zIndex++;
    const unique=base=>{let id=base,n=1;while(candidate.tracks.some(t=>t.id===id))id=base+'_'+n++;return id;};
    const videoTrack=unique('dissolve_'+incoming.id);this._opAddTrack(candidate,{id:videoTrack,name:'Dissolve · '+incoming.id,kind:'visual',zIndex:newZ});
    incoming.trackId=videoTrack;
    const originalProjectDuration=candidate.timebase.durationTicks,originalMax=Math.max(...candidate.clips.map(c=>c.startTick+c.durationTicks));
    const moved=[incoming,...incomingAudio,...captions];
    const audioTrackMap=new Map();for(const c of incomingAudio){if(!audioTrackMap.has(c.trackId)){const id=unique('dissolve_audio_'+c.trackId);this._opAddTrack(candidate,{id,name:'Dissolve source audio',kind:'audio',zIndex:candidate.tracks.find(t=>t.id===c.trackId).zIndex});audioTrackMap.set(c.trackId,id);}c.trackId=audioTrackMap.get(c.trackId);}
    for(const c of moved)c.startTick-=length;
    if(params.crossfadeAudio){
      for(const c of outgoingAudio){const base=AudioEnvelope.slice(c.audio?.volumeEnvelope||[],0,outgoing.durationTicks),faded=AudioEnvelope.applyFades(base,outgoing.durationTicks,0,length);this._opSetAudioEnvelope(candidate,{clipId:c.id,volumeKeyframes:AudioEnvelope.slice(faded,0,c.durationTicks)});}
      for(const c of incomingAudio){const extended=Math.max(c.durationTicks,incoming.durationTicks),base=AudioEnvelope.slice(c.audio?.volumeEnvelope||[],0,extended),faded=AudioEnvelope.applyFades(base,extended,length,0);this._opSetAudioEnvelope(candidate,{clipId:c.id,volumeKeyframes:AudioEnvelope.slice(faded,0,c.durationTicks)});}
    }
    this._opVisualTransition(candidate,'set_transition',{clipId:outgoing.id,targetClipId:incoming.id,durationTicks:length});
    const nextMax=Math.max(...candidate.clips.map(c=>c.startTick+c.durationTicks));
    if(originalProjectDuration===originalMax&&nextMax<originalMax)candidate.timebase.durationTicks=nextMax;
    return{affectedIds:[outgoing.id,...moved.map(c=>c.id),...(params.crossfadeAudio?outgoingAudio.map(c=>c.id):[]),videoTrack,...audioTrackMap.values()]};
  }

  static _opVisualTransition(candidate,type,params={}) {
    const Transitions=require('./transitions.js'),clip=this._animationClip(candidate,params.clipId);
    if(clip.type==='audio')throw Object.assign(new Error('Visual transitions require a visual clip'),{code:'VISUAL_TRANSITION_ONLY'});
    if(candidate.clips.some(c=>c.properties?.subject_safe||c.properties?.face_safe?.required))throw Object.assign(new Error('Revalidate protected scene placement before editing visual transitions'),{code:'REVALIDATE_SAFE_LAYOUT_REQUIRED'});
    let target;
    if(type==='set_transition'){
      target=this._animationClip(candidate,params.targetClipId);
      clip.effects=(clip.effects||[]).filter(e=>!Transitions.isDissolve(e));
      clip.effects.push({type:'transition',parameters:{transitionType:'cross_dissolve',alignment:'overlap',targetClipId:target.id,durationTicks:params.durationTicks}});
    }else if(type==='remove_transition'){
      if(!(clip.effects||[]).some(Transitions.isDissolve))throw Object.assign(new Error('Clip has no outgoing dissolve'),{code:'TRANSITION_NOT_FOUND'});
      clip.effects=clip.effects.filter(e=>!Transitions.isDissolve(e));
    }else{
      clip.properties={...clip.properties,opacity_fades:{fadeInTicks:params.fadeInTicks,fadeOutTicks:params.fadeOutTicks}};
      Transitions.validateFades(candidate,clip);
      if(params.fadeInTicks===0&&params.fadeOutTicks===0)delete clip.properties.opacity_fades;
    }
    Transitions.validateProject(candidate);return{affectedIds:[clip.id,...(target?[target.id]:[])]};
  }

  static _opLayerGroup(candidate, type, params = {}) {
    const Groups=require('./layer-groups.js');
    const groupId=params.groupId;
    if(typeof groupId!=='string'||!groupId.trim())throw Object.assign(new Error('Group operation requires groupId'),{code:'INVALID_ARGUMENT'});
    candidate.layerGroups=candidate.layerGroups||[];
    let group=candidate.layerGroups.find(g=>g.id===groupId);
    if(type==='group_layers'){
      if(group)throw Object.assign(new Error('Group ID already exists'),{code:'DUPLICATE_ID'});
      group={id:groupId,name:params.name,clipIds:structuredClone(params.clipIds),transform:Groups.normalizeTransform()};
    }else if(!group)throw Object.assign(new Error('Layer group not found'),{code:'GROUP_NOT_FOUND'});
    if(!Array.isArray(group.clipIds))throw Object.assign(new Error('Group requires clipIds'),{code:'INVALID_ARGUMENT'});
    for(const id of group.clipIds){const c=candidate.clips.find(c=>c.id===id);if(!c)throw Object.assign(new Error('Group clip not found: '+id),{code:'CLIP_NOT_FOUND'});this._assertTrackNotLocked(candidate,c.trackId);if(c.metadata?.protected||c.metadata?.editable===false)throw Object.assign(new Error('Protected clip cannot be grouped or transformed'),{code:'PROTECTED_CLIP'});}
    if(candidate.clips.some(c=>c.properties?.subject_safe||c.properties?.face_safe?.required))throw Object.assign(new Error('Replan verified scene placement before editing layer groups'),{code:'REVALIDATE_SAFE_LAYOUT_REQUIRED'});
    if(type==='group_layers')candidate.layerGroups.push(group);
    else if(type==='set_group_transform'){if(!params.transform||typeof params.transform!=='object'||Array.isArray(params.transform)||!Object.keys(params.transform).length)throw Object.assign(new Error('Group transform edit requires a nonempty transform object'),{code:'INVALID_ARGUMENT'});group.transform=Groups.normalizeTransform({...group.transform,...params.transform});}
    else{if(!Groups.isIdentity(group.transform))throw Object.assign(new Error('Reset the group transform before ungrouping; transformed group compositing cannot be silently discarded'),{code:'GROUP_TRANSFORM_REQUIRES_RESET'});candidate.layerGroups=candidate.layerGroups.filter(g=>g.id!==groupId);}
    Groups.validateProject(candidate);
    return {affectedIds:[groupId,...group.clipIds]};
  }

  static _opReorderTracks(candidate, params = {}) {
    const { trackOrders } = params;
    if (!Array.isArray(trackOrders) || trackOrders.length === 0) {
      const err = new Error('reorder_tracks requires trackOrders array of { trackId, zIndex }');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }

    const affected = [], seen = new Set();
    if ((candidate.clips || []).some(c => c.properties?.subject_safe || c.properties?.face_safe?.required))
      throw Object.assign(new Error('Replan verified scene placement before reordering layers'), {code:'REVALIDATE_SAFE_LAYOUT_REQUIRED'});
    for (const order of trackOrders) {
      if (!order || seen.has(order.trackId)) throw Object.assign(new Error('Track order entries must reference distinct tracks'), {code:'INVALID_ARGUMENT'});
      seen.add(order.trackId);
      const track = (candidate.tracks || []).find(t => t.id === order.trackId);
      if (!track) {
        const err = new Error(`Track "${order.trackId}" not found`);
        err.code = 'TRACK_NOT_FOUND';
        throw err;
      }
      if (!Number.isSafeInteger(order.zIndex)) {
        const err = new Error(`zIndex must be an integer. Got: ${order.zIndex}`);
        err.code = 'INVALID_ARGUMENT';
        throw err;
      }
      if (track.zIndex !== order.zIndex) {
        this._assertTrackNotLocked(candidate, track.id);
        for (const c of candidate.clips || []) if (c.trackId === track.id) this._animationClip(candidate, c.id);
      }
      track.zIndex = order.zIndex;
      affected.push(track.id);
    }

    const indices = new Set();
    for (const track of candidate.tracks || []) {
      if (track.kind !== 'visual') continue; // Audio tracks do not share the visual stacking order.
      const key = `${track.kind}:${track.zIndex}`;
      if (indices.has(key)) throw Object.assign(new Error('Visual tracks require distinct zIndex values when reordering'), {code:'INVALID_ARGUMENT'});
      indices.add(key);
    }

    return { affectedIds: affected };
  }

  static _opModifyClip(candidate, params = {}) {
    const { clipId, typography, transform, effects, audio } = params;
    if (!clipId) {
      const err = new Error('modify_clip requires a clipId');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }

    const clip = (candidate.clips || []).find(c => c.id === clipId);
    if (!clip) {
      const err = new Error(`Clip "${clipId}" not found`);
      err.code = 'CLIP_NOT_FOUND';
      throw err;
    }

    this._assertTrackNotLocked(candidate, clip.trackId);
    if (clip.metadata?.protected || clip.metadata?.editable === false) {
      throw Object.assign(new Error('Protected clip cannot be modified'), { code: 'PROTECTED_CLIP' });
    }

    if (params.assetId !== undefined) {
      clip.assetId = params.assetId;
    }

    if (typography && typeof typography === 'object') {
      clip.typography = { ...(clip.typography || {}), ...typography };
    }

    if (transform && typeof transform === 'object') {
      clip.transform = { ...(clip.transform || {}), ...transform };
    }

    if (Array.isArray(effects)) {
      clip.effects = effects;
    }

    if (audio && typeof audio === 'object') {
      clip.audio = { ...(clip.audio || {}), ...audio };
    }

    return { affectedIds: [clipId] };
  }

  static _opUpdateKeyframe(candidate, params = {}) {
    const { clipId, property, offsetTick, value, easing, easingDomain } = params;
    if (!clipId || !property || offsetTick === undefined) {
      const err = new Error('update_keyframe requires clipId, property, and offsetTick');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }

    const clip = this._animationClip(candidate, clipId);
    this._assertMaskAnimationSafe(candidate,property);

    const anim = (candidate.animations || []).find(a => a.clipId === clipId && a.property === property);
    if (!anim) {
      const err = new Error(`No animation track found for clip "${clipId}" and property "${property}"`);
      err.code = 'ANIMATION_NOT_FOUND';
      throw err;
    }

    const kf = (anim.keyframes || []).find(k => k.offsetTick === offsetTick);
    if (!kf) {
      const err = new Error(`Keyframe at offsetTick ${offsetTick} not found for clip "${clipId}"`);
      err.code = 'KEYFRAME_NOT_FOUND';
      throw err;
    }

    if (value !== undefined) kf.value = value;
    if (easing !== undefined) { kf.easing = easing; delete kf.easingDomain; }
    if (easingDomain !== undefined) kf.easingDomain = structuredClone(easingDomain);
    this._validateAnimationKeyframes(clip, property, anim.keyframes);

    return { affectedIds: [clipId] };
  }

  static _assertTrackNotLocked(candidate, trackId) {
    const track = (candidate.tracks || []).find(t => t.id === trackId);
    if (track && track.locked) {
      const err = new Error(`Cannot modify locked track "${track.id}"`);
      err.code = 'TRACK_LOCKED';
      throw err;
    }
  }

  static _updateProjectDuration(candidate) {
    let maxEnd = 0;
    for (const c of candidate.clips || []) {
      const end = (c.startTick || 0) + (c.durationTicks || 0);
      if (end > maxEnd) maxEnd = end;
    }
    if (candidate.timebase) {
      candidate.timebase.durationTicks = Math.max(candidate.timebase.durationTicks || 0, maxEnd);
    }
  }

  static _opRippleTrim(candidate, params = {}) {
    const { clipId, edge, deltaTicks } = params;
    if (!clipId || !edge || !Number.isSafeInteger(deltaTicks)) {
      throw Object.assign(new Error('ripple_trim requires clipId, edge and integer deltaTicks'), { code: 'INVALID_ARGUMENT' });
    }
    const normEdge = (edge === 'in' || edge === 'start') ? 'start' : (edge === 'out' || edge === 'end') ? 'end' : edge;
    if (normEdge !== 'start' && normEdge !== 'end') {
      throw Object.assign(new Error(`Invalid edge: "${edge}"`), { code: 'INVALID_ARGUMENT' });
    }
    const clip = this._animationClip(candidate, clipId);
    if (deltaTicks === 0) return { affectedIds: [] };
    const oldEnd = clip.startTick + clip.durationTicks;
    const newDuration = clip.durationTicks + (normEdge === 'end' ? deltaTicks : -deltaTicks);
    if (newDuration <= 0) {
      throw Object.assign(new Error('Ripple trim would result in non-positive duration'), { code: 'INVALID_DURATION' });
    }
    const sliced = this._sliceClipAnimations(candidate, clip, normEdge === 'start' ? deltaTicks : 0, newDuration, clipId);
    const slicedAudio=this._sliceAudioEnvelope(clip,normEdge==='start'?deltaTicks:0,newDuration);
    const slicedFades=require('./transitions').sliceFades(candidate,clip,normEdge==='start'?deltaTicks:0,newDuration);
    const shift = normEdge === 'end' ? deltaTicks : params.rippleShiftDownstream ? -deltaTicks : 0;
    const downstream = shift ? (candidate.clips || []).filter(c => c.trackId === clip.trackId && c.id !== clipId && c.startTick >= oldEnd) : [];
    for (const other of downstream) this._animationClip(candidate, other.id);
    this._adjustSourceWindow(candidate, clip, normEdge === 'start' ? deltaTicks : 0, normEdge === 'end' ? deltaTicks : 0);
    // A ripple-in edit removes the head and closes the gap. Without the explicit
    // ripple flag, moving only the in-point leaves its absolute timeline end fixed.
    if (normEdge === 'start' && !params.rippleShiftDownstream) clip.startTick += deltaTicks;
    clip.durationTicks = newDuration;
    if(slicedAudio)clip.audio.volumeEnvelope=slicedAudio;
    if(slicedFades)clip.properties.opacity_fades=slicedFades;
    for (const other of downstream) other.startTick += shift;
    candidate.animations = (candidate.animations || []).filter(a => a.clipId !== clipId).concat(sliced);
    this._updateProjectDuration(candidate);
    return { affectedIds: [clipId, ...downstream.map(c => c.id)] };
  }

  static _adjustSourceWindow(candidate, clip, inDelta, outDelta) {
    if (!clip.source || !['video', 'audio'].includes(clip.type)) return;
    if(!Number.isSafeInteger(inDelta)||!Number.isSafeInteger(outDelta))throw Object.assign(new Error('Source offsets require safe integer ticks'),{code:'INVALID_ARGUMENT'});
    const originalClip=structuredClone(clip);
    const oldIn=clip.source.trimInTick??0,oldOut=clip.source.trimOutTick??oldIn+clip.durationTicks;
    const nextIn=oldIn+inDelta,nextOut=oldOut+outDelta;
    require('./source-window').validateWindow(candidate,clip,nextIn,nextOut);
    clip.source.trimInTick=nextIn;clip.source.trimOutTick=nextOut;
    require('./source-frame-binding').rebind(candidate,originalClip,clip);
  }

  static _opSlipClip(candidate, params = {}) {
    const { clipId, deltaTicks } = params;
    if (!clipId || deltaTicks === undefined) {
      const err = new Error('slip_clip requires clipId and deltaTicks');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }
    const clip = (candidate.clips || []).find(c => c.id === clipId);
    if (!clip) {
      const err = new Error(`Clip "${clipId}" not found`);
      err.code = 'CLIP_NOT_FOUND';
      throw err;
    }
    this._assertTrackNotLocked(candidate, clip.trackId);

    if(!Number.isSafeInteger(deltaTicks))throw Object.assign(new Error('Slip requires safe integer deltaTicks'),{code:'INVALID_ARGUMENT'});
    if(!['video','audio'].includes(clip.type)||!clip.source?.assetId)throw Object.assign(new Error('Slip requires a timed video or audio source'),{code:'CLIP_TYPE_MISMATCH'});
    const originalClip=structuredClone(clip);
    const curIn=clip.source.trimInTick??0,curOut=clip.source.trimOutTick??curIn+clip.durationTicks;
    const newIn=curIn+deltaTicks,newOut=curOut+deltaTicks;
    require('./source-window').validateWindow(candidate,clip,newIn,newOut,'SLIP_OUT_OF_BOUNDS');

    clip.source.trimInTick = newIn;
    clip.source.trimOutTick = newOut;
    require('./source-frame-binding').rebind(candidate,originalClip,clip);
    return { affectedIds: [clipId] };
  }

  static _opSlideClip(candidate, params = {}) {
    const { clipId, deltaTicks } = params;
    if (!clipId || !Number.isSafeInteger(deltaTicks)) {
      throw Object.assign(new Error('slide_clip requires clipId and integer deltaTicks'), { code: 'INVALID_ARGUMENT' });
    }
    const clip = this._animationClip(candidate, clipId);
    if (deltaTicks === 0) return { affectedIds: [] };
    const trackClips = (candidate.clips || []).filter(c => c.trackId === clip.trackId).sort((a, b) => a.startTick - b.startTick);
    const idx = trackClips.findIndex(c => c.id === clipId);
    const prevClip = idx > 0 ? trackClips[idx - 1] : null;
    const nextClip = idx < trackClips.length - 1 ? trackClips[idx + 1] : null;
    if ((deltaTicks < 0 && !prevClip) || (deltaTicks > 0 && !nextClip) ||
        (prevClip && prevClip.startTick + prevClip.durationTicks !== clip.startTick) ||
        (nextClip && clip.startTick + clip.durationTicks !== nextClip.startTick)) {
      throw Object.assign(new Error('Sliding requires adjacent neighbors at the changed boundaries'), { code: 'SLIDE_BOUNDARY_ERROR' });
    }
    for (const neighbor of [prevClip, nextClip].filter(Boolean)) this._animationClip(candidate, neighbor.id);
    if ((prevClip && prevClip.durationTicks + deltaTicks <= 0) || (nextClip && nextClip.durationTicks - deltaTicks <= 0)) {
      throw Object.assign(new Error('Slide delta exceeds a neighboring clip duration'), { code: 'INVALID_DURATION' });
    }
    // The middle clip moves intact, so its source and clip-local keyframes stay
    // unchanged. Only its neighbors have their animation/source windows sliced.
    const replacements = [];
    if (prevClip) {
      replacements.push(...this._sliceClipAnimations(candidate, prevClip, 0, prevClip.durationTicks + deltaTicks, prevClip.id));
      const fades=require('./transitions').sliceFades(candidate,prevClip,0,prevClip.durationTicks+deltaTicks);if(fades)prevClip.properties.opacity_fades=fades;
      const audio=this._sliceAudioEnvelope(prevClip,0,prevClip.durationTicks+deltaTicks);
      if(audio)prevClip.audio.volumeEnvelope=audio;
      this._adjustSourceWindow(candidate, prevClip, 0, deltaTicks);
      prevClip.durationTicks += deltaTicks;
    }
    if (nextClip) {
      replacements.push(...this._sliceClipAnimations(candidate, nextClip, deltaTicks, nextClip.durationTicks - deltaTicks, nextClip.id));
      const fades=require('./transitions').sliceFades(candidate,nextClip,deltaTicks,nextClip.durationTicks-deltaTicks);if(fades)nextClip.properties.opacity_fades=fades;
      const audio=this._sliceAudioEnvelope(nextClip,deltaTicks,nextClip.durationTicks-deltaTicks);
      if(audio)nextClip.audio.volumeEnvelope=audio;
      this._adjustSourceWindow(candidate, nextClip, deltaTicks, 0);
      nextClip.startTick += deltaTicks;
      nextClip.durationTicks -= deltaTicks;
    }
    clip.startTick += deltaTicks;
    const adjusted = new Set([prevClip?.id, nextClip?.id].filter(Boolean));
    candidate.animations = (candidate.animations || []).filter(a => !adjusted.has(a.clipId)).concat(replacements);
    return { affectedIds: [clipId, ...adjusted] };
  }

  static _opSetTrackState(candidate, params = {}) {
    const { trackId, muted, locked, visible, name } = params;
    if (!trackId) {
      const err = new Error('set_track_state requires trackId');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }
    const track = (candidate.tracks || []).find(t => t.id === trackId);
    if (!track) {
      const err = new Error(`Track "${trackId}" not found`);
      err.code = 'TRACK_NOT_FOUND';
      throw err;
    }
    for (const [key, value] of Object.entries({muted, locked, visible})) if (value !== undefined && typeof value !== 'boolean') throw Object.assign(new Error(`${key} must be boolean`), {code:'INVALID_ARGUMENT'});
    if (name !== undefined) {
      this._assertTrackNotLocked(candidate, track.id);
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 100) throw Object.assign(new Error('Track name must be 1–100 characters'), {code:'INVALID_ARGUMENT'});
      track.name = name.trim();
    }
    if (muted !== undefined) track.muted = muted;
    if (locked !== undefined) track.locked = !!locked;
    if (visible !== undefined) track.visible = !!visible;
    return { affectedIds: [trackId] };
  }

  static _opAttachColorGrade(candidate, params = {}) {
    const { clipId, gradeId, grade } = params;
    if (!clipId && !params.projectLevel) {
      const err = new Error('attach_color_grade requires clipId or projectLevel: true');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }

    if (!grade && !gradeId) {
      const err = new Error('attach_color_grade requires a "grade" object or "gradeId"');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }

    let targetContainer;
    let targetId;
    if (clipId) {
      const clip = (candidate.clips || []).find(c => c.id === clipId);
      if (!clip) {
        const err = new Error(`Clip "${clipId}" not found`);
        err.code = 'CLIP_NOT_FOUND';
        throw err;
      }
      this._assertTrackNotLocked(candidate, clip.trackId);
      targetContainer = clip;
      targetId = clipId;
    } else {
      targetContainer = candidate;
      targetId = candidate.id || 'project';
    }

    let gradePayload = grade !== undefined ? structuredClone(grade) : gradeId;
    if (typeof gradePayload === 'object' && gradePayload !== null) {
      // Validate LUT block if present and enabled
      if (gradePayload.lut && gradePayload.lut.enabled) {
        const lid = gradePayload.lut.lutId || gradePayload.lut.assetId;
        if (!lid && !gradePayload.lut.path) {
          const err = new Error('lut.enabled is true but no lutId or path was specified');
          err.code = 'ERR_UNREGISTERED_LUT_ID';
          throw err;
        }
        if (lid) {
          if (isSentinelId(lid)) {
            const err = new Error(`Cannot execute grade with policy sentinel "${lid}"`);
            err.code = 'ERR_SENTINEL_NOT_EXECUTABLE';
            throw err;
          }
          if (!isCertifiedLutId(lid)) {
            const err = new Error(`Unregistered LUT identifier "${lid}"`);
            err.code = 'ERR_UNREGISTERED_LUT_ID';
            throw err;
          }
          const resolved = resolveCertifiedLut(lid);
          gradePayload.lut.assetId = lid;
          gradePayload.lut.path = resolved.relativePath;
          gradePayload.lut.sha256 = resolved.sha256;
          gradePayload.lut.size = resolved.size;
        }
      }

      // Numeric finite & bounds checks
      if (gradePayload.exposure !== undefined) {
        if (typeof gradePayload.exposure !== 'number' || !Number.isFinite(gradePayload.exposure) || gradePayload.exposure < -6.0 || gradePayload.exposure > 6.0) {
          const err = new Error(`exposure must be finite number in [-6.0, 6.0], got ${gradePayload.exposure}`);
          err.code = 'ERR_PARAM_OUT_OF_BOUNDS';
          throw err;
        }
      }

      if (gradePayload.whiteBalance) {
        const { temperature, tint } = gradePayload.whiteBalance;
        if (temperature !== undefined && (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < -1.0 || temperature > 1.0)) {
          const err = new Error(`whiteBalance.temperature must be in [-1.0, 1.0], got ${temperature}`);
          err.code = 'ERR_PARAM_OUT_OF_BOUNDS';
          throw err;
        }
        if (tint !== undefined && (typeof tint !== 'number' || !Number.isFinite(tint) || tint < -1.0 || tint > 1.0)) {
          const err = new Error(`whiteBalance.tint must be in [-1.0, 1.0], got ${tint}`);
          err.code = 'ERR_PARAM_OUT_OF_BOUNDS';
          throw err;
        }
      }

      const val = validateColorGrade(gradePayload);
      if (!val.valid) {
        const err = new Error(`Color grade validation failed: ${val.errors.join('; ')}`);
        err.code = 'ERR_COLOR_GRADE_VALIDATION_FAILED';
        throw err;
      }
    }

    const previousGrade = targetContainer.colorGrade ? structuredClone(targetContainer.colorGrade) : null;
    targetContainer.colorGrade = gradePayload;

    const inverse = previousGrade ? {
      type: 'attach_color_grade',
      params: { clipId: params.clipId, projectLevel: params.projectLevel, grade: previousGrade }
    } : {
      type: 'remove_color_grade',
      params: { clipId: params.clipId, projectLevel: params.projectLevel }
    };

    return { affectedIds: [targetId], inverse };
  }

  static _opAdjustColorParams(candidate, params = {}) {
    const { clipId } = params;
    if (!clipId && !params.projectLevel) {
      const err = new Error('adjust_color_params requires clipId or projectLevel: true');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }

    let targetContainer;
    let targetId;
    if (clipId) {
      const clip = (candidate.clips || []).find(c => c.id === clipId);
      if (!clip) {
        const err = new Error(`Clip "${clipId}" not found`);
        err.code = 'CLIP_NOT_FOUND';
        throw err;
      }
      this._assertTrackNotLocked(candidate, clip.trackId);
      targetContainer = clip;
      targetId = clipId;
    } else {
      targetContainer = candidate;
      targetId = candidate.id || 'project';
    }

    if (!targetContainer.colorGrade || typeof targetContainer.colorGrade !== 'object') {
      const err = new Error('Cannot adjust color parameters: target has no attached color grade object');
      err.code = 'ERR_NO_ATTACHED_GRADE';
      throw err;
    }

    const adjustments = params.adjustments;
    if (!adjustments || typeof adjustments !== 'object' || Array.isArray(adjustments)) {
      const err = new Error('adjust_color_params requires an "adjustments" object');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }

    const ALLOWED_KEYS = new Set([
      'enabled', 'name', 'exposure', 'whiteBalance', 'primary',
      'curves', 'hsl', 'lut', 'skinProtection', 'colorSpaces'
    ]);

    for (const key of Object.keys(adjustments)) {
      if (!ALLOWED_KEYS.has(key)) {
        const err = new Error(`Invalid parameter path "${key}" in adjust_color_params`);
        err.code = 'ERR_INVALID_PARAM_PATH';
        throw err;
      }
    }

    const currentGrade = structuredClone(targetContainer.colorGrade);
    const previousAdjustments = {};

    if (adjustments.enabled !== undefined) {
      previousAdjustments.enabled = currentGrade.enabled;
      currentGrade.enabled = Boolean(adjustments.enabled);
    }

    if (adjustments.name !== undefined) {
      previousAdjustments.name = currentGrade.name;
      currentGrade.name = String(adjustments.name);
    }

    if (adjustments.exposure !== undefined) {
      const exp = adjustments.exposure;
      if (typeof exp !== 'number' || !Number.isFinite(exp) || exp < -6.0 || exp > 6.0) {
        const err = new Error(`exposure adjustment must be finite number in [-6.0, 6.0], got ${exp}`);
        err.code = 'ERR_PARAM_OUT_OF_BOUNDS';
        throw err;
      }
      previousAdjustments.exposure = currentGrade.exposure;
      currentGrade.exposure = exp;
    }

    if (adjustments.whiteBalance) {
      previousAdjustments.whiteBalance = structuredClone(currentGrade.whiteBalance || { temperature: 0, tint: 0 });
      if (!currentGrade.whiteBalance) currentGrade.whiteBalance = { temperature: 0, tint: 0 };
      if (adjustments.whiteBalance.temperature !== undefined) {
        const t = adjustments.whiteBalance.temperature;
        if (typeof t !== 'number' || !Number.isFinite(t) || t < -1.0 || t > 1.0) {
          const err = new Error(`whiteBalance.temperature must be finite in [-1.0, 1.0], got ${t}`);
          err.code = 'ERR_PARAM_OUT_OF_BOUNDS';
          throw err;
        }
        currentGrade.whiteBalance.temperature = t;
      }
      if (adjustments.whiteBalance.tint !== undefined) {
        const ti = adjustments.whiteBalance.tint;
        if (typeof ti !== 'number' || !Number.isFinite(ti) || ti < -1.0 || ti > 1.0) {
          const err = new Error(`whiteBalance.tint must be finite in [-1.0, 1.0], got ${ti}`);
          err.code = 'ERR_PARAM_OUT_OF_BOUNDS';
          throw err;
        }
        currentGrade.whiteBalance.tint = ti;
      }
    }

    if (adjustments.primary) {
      previousAdjustments.primary = structuredClone(currentGrade.primary || {});
      if (!currentGrade.primary) currentGrade.primary = { lift: [0,0,0], gamma: [1,1,1], gain: [1,1,1], offset: [0,0,0] };
      const boundsMap = {
        lift: [-1.0, 1.0],
        gamma: [0.1, 5.0],
        gain: [0.0, 5.0],
        offset: [-1.0, 1.0]
      };
      for (const [k, bounds] of Object.entries(boundsMap)) {
        if (adjustments.primary[k] !== undefined) {
          const arr = adjustments.primary[k];
          if (!Array.isArray(arr) || arr.length !== 3 || !arr.every(v => typeof v === 'number' && Number.isFinite(v) && v >= bounds[0] && v <= bounds[1])) {
            const err = new Error(`primary.${k} must be array of 3 finite numbers in [${bounds[0]}, ${bounds[1]}]`);
            err.code = 'ERR_PARAM_OUT_OF_BOUNDS';
            throw err;
          }
          currentGrade.primary[k] = [...arr];
        }
      }
    }

    if (adjustments.curves) {
      previousAdjustments.curves = structuredClone(currentGrade.curves || {});
      if (!currentGrade.curves) currentGrade.curves = {};
      for (const [chan, pts] of Object.entries(adjustments.curves)) {
        if (!Array.isArray(pts) || pts.length < 2) {
          const err = new Error(`curves.${chan} must have at least 2 control points`);
          err.code = 'ERR_INVALID_CURVE';
          throw err;
        }
        for (let i = 0; i < pts.length; i++) {
          if (pts[i].x === undefined || pts[i].y === undefined ||
              typeof pts[i].x !== 'number' || typeof pts[i].y !== 'number' ||
              !Number.isFinite(pts[i].x) || !Number.isFinite(pts[i].y) ||
              pts[i].x < 0 || pts[i].x > 1 || pts[i].y < 0 || pts[i].y > 1) {
            const err = new Error(`curves.${chan} point ${i} x and y must be finite numbers in [0.0, 1.0]`);
            err.code = 'ERR_INVALID_CURVE';
            throw err;
          }
          if (i > 0 && pts[i].x < pts[i - 1].x) {
            const err = new Error(`curves.${chan} points must be monotonically non-decreasing in x`);
            err.code = 'ERR_INVALID_CURVE';
            throw err;
          }
        }
        currentGrade.curves[chan] = structuredClone(pts);
      }
    }

    if (adjustments.hsl) {
      previousAdjustments.hsl = structuredClone(currentGrade.hsl || {});
      if (!currentGrade.hsl) currentGrade.hsl = {};
      for (const [chan, hVal] of Object.entries(adjustments.hsl)) {
        if (!currentGrade.hsl[chan]) currentGrade.hsl[chan] = { hue: 0, saturation: 0, lightness: 0 };
        if (hVal.hue !== undefined) {
          if (typeof hVal.hue !== 'number' || !Number.isFinite(hVal.hue) || hVal.hue < -180 || hVal.hue > 180) {
            const err = new Error(`hsl.${chan}.hue must be finite in [-180, 180]`);
            err.code = 'ERR_PARAM_OUT_OF_BOUNDS';
            throw err;
          }
          currentGrade.hsl[chan].hue = hVal.hue;
        }
        if (hVal.saturation !== undefined) {
          if (typeof hVal.saturation !== 'number' || !Number.isFinite(hVal.saturation) || hVal.saturation < -1.0 || hVal.saturation > 1.0) {
            const err = new Error(`hsl.${chan}.saturation must be finite in [-1.0, 1.0]`);
            err.code = 'ERR_PARAM_OUT_OF_BOUNDS';
            throw err;
          }
          currentGrade.hsl[chan].saturation = hVal.saturation;
        }
        if (hVal.lightness !== undefined) {
          if (typeof hVal.lightness !== 'number' || !Number.isFinite(hVal.lightness) || hVal.lightness < -1.0 || hVal.lightness > 1.0) {
            const err = new Error(`hsl.${chan}.lightness must be finite in [-1.0, 1.0]`);
            err.code = 'ERR_PARAM_OUT_OF_BOUNDS';
            throw err;
          }
          currentGrade.hsl[chan].lightness = hVal.lightness;
        }
      }
    }

    if (adjustments.lut) {
      previousAdjustments.lut = structuredClone(currentGrade.lut || { enabled: false, intensity: 1.0, interpolation: 'tetrahedral' });
      if (!currentGrade.lut) currentGrade.lut = { enabled: false, intensity: 1.0, interpolation: 'tetrahedral' };
      if (adjustments.lut.enabled !== undefined) currentGrade.lut.enabled = Boolean(adjustments.lut.enabled);
      if (adjustments.lut.lutId !== undefined) {
        const lid = adjustments.lut.lutId;
        if (isSentinelId(lid)) {
          const err = new Error(`Policy sentinel "${lid}" cannot be applied as an executable LUT`);
          err.code = 'ERR_SENTINEL_NOT_EXECUTABLE';
          throw err;
        }
        if (!isCertifiedLutId(lid)) {
          const err = new Error(`Unknown LUT identifier "${lid}"`);
          err.code = 'ERR_UNREGISTERED_LUT_ID';
          throw err;
        }
        const resolved = resolveCertifiedLut(lid);
        currentGrade.lut.assetId = lid;
        currentGrade.lut.path = resolved.relativePath;
        currentGrade.lut.sha256 = resolved.sha256;
        currentGrade.lut.size = resolved.size;
      }
      if (adjustments.lut.intensity !== undefined) {
        const inte = adjustments.lut.intensity;
        if (typeof inte !== 'number' || !Number.isFinite(inte) || inte < 0.0 || inte > 1.0) {
          const err = new Error(`lut.intensity must be finite number in [0.0, 1.0], got ${inte}`);
          err.code = 'ERR_PARAM_OUT_OF_BOUNDS';
          throw err;
        }
        currentGrade.lut.intensity = inte;
      }
      if (adjustments.lut.interpolation !== undefined) {
        const validInterp = ['tetrahedral', 'trilinear', 'nearest'];
        if (!validInterp.includes(adjustments.lut.interpolation)) {
          const err = new Error(`lut.interpolation must be one of: ${validInterp.join(', ')}`);
          err.code = 'ERR_PARAM_OUT_OF_BOUNDS';
          throw err;
        }
        currentGrade.lut.interpolation = adjustments.lut.interpolation;
      }
    }

    if (adjustments.skinProtection) {
      previousAdjustments.skinProtection = structuredClone(currentGrade.skinProtection || { enabled: false, weight: 0.8, tolerance: 0.3 });
      if (!currentGrade.skinProtection) currentGrade.skinProtection = { enabled: false, weight: 0.8, tolerance: 0.3 };
      if (adjustments.skinProtection.enabled !== undefined) currentGrade.skinProtection.enabled = Boolean(adjustments.skinProtection.enabled);
      if (adjustments.skinProtection.weight !== undefined) {
        const w = adjustments.skinProtection.weight;
        if (typeof w !== 'number' || !Number.isFinite(w) || w < 0.0 || w > 1.0) {
          const err = new Error(`skinProtection.weight must be in [0.0, 1.0]`);
          err.code = 'ERR_PARAM_OUT_OF_BOUNDS';
          throw err;
        }
        currentGrade.skinProtection.weight = w;
      }
      if (adjustments.skinProtection.tolerance !== undefined) {
        const tol = adjustments.skinProtection.tolerance;
        if (typeof tol !== 'number' || !Number.isFinite(tol) || tol < 0.0 || tol > 1.0) {
          const err = new Error(`skinProtection.tolerance must be in [0.0, 1.0]`);
          err.code = 'ERR_PARAM_OUT_OF_BOUNDS';
          throw err;
        }
        currentGrade.skinProtection.tolerance = tol;
      }
    }

    const val = validateColorGrade(currentGrade);
    if (!val.valid) {
      const err = new Error(`Adjusted color grade invalid: ${val.errors.join('; ')}`);
      err.code = 'ERR_COLOR_GRADE_VALIDATION_FAILED';
      throw err;
    }

    currentGrade.revision = (currentGrade.revision || 0) + 1;
    targetContainer.colorGrade = currentGrade;

    const inverse = {
      type: 'adjust_color_params',
      params: { clipId: params.clipId, projectLevel: params.projectLevel, adjustments: previousAdjustments }
    };

    return { affectedIds: [targetId], inverse };
  }

  static _opRemoveColorGrade(candidate, params = {}) {
    const { clipId } = params;
    if (!clipId && !params.projectLevel) {
      const err = new Error('remove_color_grade requires clipId or projectLevel: true');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }

    let targetContainer;
    let targetId;
    if (clipId) {
      const clip = (candidate.clips || []).find(c => c.id === clipId);
      if (!clip) {
        const err = new Error(`Clip "${clipId}" not found`);
        err.code = 'CLIP_NOT_FOUND';
        throw err;
      }
      this._assertTrackNotLocked(candidate, clip.trackId);
      targetContainer = clip;
      targetId = clipId;
    } else {
      targetContainer = candidate;
      targetId = candidate.id || 'project';
    }

    if (!targetContainer.colorGrade) {
      const err = new Error('Cannot remove color grade: target has no attached color grade');
      err.code = 'ERR_NO_GRADE_TO_REMOVE';
      throw err;
    }

    const removedGrade = structuredClone(targetContainer.colorGrade);
    delete targetContainer.colorGrade;

    const inverse = {
      type: 'attach_color_grade',
      params: { clipId: params.clipId, projectLevel: params.projectLevel, grade: removedGrade }
    };

    return { affectedIds: [targetId], inverse };
  }

  static _opInvalidateAndRegenerateSidecar(candidate, params = {}, operation = {}) {
    if (!candidate || typeof candidate !== 'object') {
      const err = new Error('invalidate_and_regenerate_sidecar requires a valid target object');
      err.code = 'INVALID_ARGUMENT';
      throw err;
    }

    const affectedIds = [params.target_asset || params.sidecar_type || 'sidecar_metadata'];
    const inverse = {
      type: 'invalidate_and_regenerate_sidecar',
      params: {
        action: 'rollback_invalidation',
        previous_state: structuredClone(candidate)
      }
    };

    if (candidate.stale_cache_marker !== undefined) {
      candidate.stale_cache_marker = false;
      candidate.cached_project_revision = params.target_revision || 1;
      candidate.regenerated_at = params.regenerated_at || new Date().toISOString();
      candidate.status = 'VALID';
    }

    if (candidate.cached_asset_sha256 !== undefined) {
      candidate.invalidated_stale_sha256 = candidate.cached_asset_sha256;
      candidate.cached_asset_sha256 = params.reconciled_asset_sha256;
      candidate.reconciled_at = params.reconciled_at || new Date().toISOString();
      candidate.status = 'VALID';
    }

    return { affectedIds, inverse };
  }
}

module.exports = {
  OperationExecutor
};
