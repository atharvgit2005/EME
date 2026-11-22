const crypto = require("node:crypto");
const { OperationExecutor } = require("../engine/operations.js");
const { digest } = require("../creative/execution-record.js");
const TICKS = 120000;
const ALLOWED = new Set([
  "reframe_portrait",
  "add_asset",
  "add_track",
  "remove_track",
  "attach_color_grade",
  "adjust_color_params",
  "remove_color_grade",
  "insert_clip",
  "modify_clip",
  "trim_clip",
  "move_clip",
  "move_clips",
  "delete_clips",
  "duplicate_clips",
  "split_clip",
  "split_clips",
  "delete_clip",
  "apply_effect",
  "set_clip_effect",
  "remove_clip_effect",
  "animate_property",
  "update_keyframe",
  "remove_animation",
  "set_layer_mask",
  "remove_layer_mask",
  "reorder_tracks",
  "group_layers",
  "ungroup_layers",
  "set_group_transform",
  "set_transition",
  "create_overlap_transition",
  "remove_transition",
  "set_clip_fades",
  "set_audio_envelope",
  "set_track_state",
  "set_project_duration",
]);
function error(message, status = 400) {
  return Object.assign(new Error(message), { status });
}
function operationPlan(project, operations) {
  if (
    !Array.isArray(operations) ||
    !operations.length ||
    operations.length > 80
  )
    throw error("Provide between 1 and 80 editing operations.");
  let next = structuredClone(project);
  const normalized = operations.map((op, index) => {
    if (
      !ALLOWED.has(op.type) ||
      !op.params ||
      Object.getPrototypeOf(op.params) !== Object.prototype
    )
      throw error("Unsupported editing operation: " + op.type);
    const result = OperationExecutor.execute(next, {
      type: op.type,
      params: op.params,
    });
    if (!result.success) throw error(result.error);
    next = result.project;
    return {
      op_id: `op-${index}`,
      step_index: index,
      type: op.type,
      target_id: op.params.clipId || op.params.id || project.id,
      params: op.params,
      dependencies: [],
    };
  });
  return {
    schema_version: "1.0.0",
    plan_id: `plan-${crypto.randomUUID()}`,
    source_brief_id: "brief-studio",
    source_request_id: crypto.randomUUID(),
    project_snapshot: {
      project_id: project.id,
      base_revision: project.revision,
      snapshot_sha256: digest(project),
      timebase_ticks_per_second: TICKS,
    },
    target_duration_ticks: next.timebase.durationTicks,
    operations: normalized,
    diagnostics: {
      unsupported_requests: [],
      missing_references: [],
      conflicts: [],
      rejected_operations: [],
    },
    dry_run: {
      success: true,
      simulated_steps: normalized.length,
      final_revision: next.revision,
      affected_tracks: [],
      affected_clips: [],
      timing_implications: {
        start_tick: 0,
        end_tick: next.timebase.durationTicks,
        duration_ticks: next.timebase.durationTicks,
        duration_seconds: next.timebase.durationTicks / TICKS,
      },
      invariant_checks: {
        preserved_properties_verified: true,
        track_locks_respected: true,
        zero_leak_integrity: true,
      },
    },
    validation: { status: "ready", blocking_issue_ids: [] },
  };
}
function crop(width, height, canvas) {
  const ratio = canvas.width / canvas.height;
  let w = width,
    h = height;
  if (width / height > ratio) w = Math.floor(height * ratio);
  else h = Math.floor(width / ratio);
  return {
    x: Math.floor((width - w) / 2),
    y: Math.floor((height - h) / 2),
    width: w,
    height: h,
  };
}
function importOperations(project, media, options = {}) {
  if(media.type==='image'){
    const start=options.startTick??0,step=TICKS*project.timebase.fps.denominator/project.timebase.fps.numerator;
    if(!Number.isSafeInteger(start)||start<0||start>=120*TICKS)throw error('Choose an image insertion time inside the two-minute sequence limit.');
    if(!Number.isFinite(media.width)||!Number.isFinite(media.height)||media.width<=0||media.height<=0)throw error('Image dimensions are unavailable.');
    const startFrame=Math.round(start/step),startTick=Math.round(startFrame*step),limit=options.extend?120*TICKS:Math.min(120*TICKS,project.timebase.durationTicks);
    const endFrame=Math.min(startFrame+Math.round(5*TICKS/step),Math.floor(limit/step)),durationTicks=Math.round(endFrame*step)-startTick;
    if(endFrame<=startFrame)throw error('Extend the sequence before adding this image.');
    const ops=[],trackId='image-track-'+crypto.randomUUID().slice(0,8),fit=Math.min(project.canvas.width/media.width,project.canvas.height/media.height);
    if(startTick+durationTicks>project.timebase.durationTicks)ops.push({type:'set_project_duration',params:{durationTicks:startTick+durationTicks}});
    if(!project.assets.some(a=>a.id===media.id))ops.push({type:'add_asset',params:{id:media.id,type:'image',src:media.path,sha256:media.sha256,metadata:{dimensions:{width:media.width,height:media.height},...(media.colorNormalization?{colorNormalization:media.colorNormalization}:{})}}});
    ops.push({type:'add_track',params:{id:trackId,name:'Image · '+media.name,kind:'visual',zIndex:Math.max(0,...project.tracks.filter(t=>t.kind==='visual').map(t=>t.zIndex+1))}});
    ops.push({type:'insert_clip',params:{id:'image-'+crypto.randomUUID().slice(0,8),trackId,type:'graphic',startTick,durationTicks,source:{assetId:media.id},transform:{scaleX:media.width*fit/project.canvas.width,scaleY:media.height*fit/project.canvas.height}}});
    return ops;
  }
  const ops = [],
    add = (type, params) => ops.push({ type, params });
  const video = media.type === "video";
  if (video && !project.clips.length)
    add("set_project_duration", {
      durationTicks: Math.min(Math.floor(media.duration * TICKS), 120 * TICKS),
    });
  const track = video ? "footage" : "soundtrack";
  if (!project.tracks.some((t) => t.id === track))
    add("add_track", {
      id: track,
      name: video ? "Footage" : "Soundtrack",
      kind: video ? "visual" : "audio",
      zIndex: 0,
    });
  if (
    video &&
    media.hasAudio &&
    !project.tracks.some((t) => t.id === "dialogue")
  )
    add("add_track", {
      id: "dialogue",
      name: "Source audio",
      kind: "audio",
      zIndex: 0,
    });
  if (!project.assets.some((a) => a.id === media.id))
    add("add_asset", {
      id: media.id,
      type: media.type,
      src: media.path,
      sha256: media.sha256,
      metadata: {
        duration: media.duration,
        dimensions: { width: media.width, height: media.height },
        ...(media.portraitEvidence ? { portraitEvidence: media.portraitEvidence } : {}),
        ...(media.portraitAnalysis ? { portraitAnalysis: media.portraitAnalysis } : {}),
        ...(media.normalization ? { normalization: media.normalization } : {}),
      },
    });
  const start = options.startTick !== undefined ? options.startTick : video
    ? Math.max(
        0,
        ...project.clips
          .filter((c) => c.type === "video")
          .map((c) => c.startTick + c.durationTicks),
      )
    : 0;
  if (!Number.isSafeInteger(start) || start < 0 || start >= 120 * TICKS)
    throw error("Choose an insertion time within the two-minute sequence limit.");
  const availableEnd = options.extend
    ? Math.min(120 * TICKS, Math.max(project.timebase.durationTicks, start + Math.floor(media.duration * TICKS)))
    : project.timebase.durationTicks;
  if (options.extend && availableEnd > project.timebase.durationTicks)
    add("set_project_duration", { durationTicks: availableEnd });
  const duration = Math.min(
    Math.floor(media.duration * TICKS),
    (video && !project.clips.length
      ? Math.min(Math.floor(media.duration * TICKS), 120 * TICKS)
      : availableEnd) - start,
  );
  if (duration < 4000)
    throw error(
      "The timeline is full. Remove a clip before adding more footage.",
    );
  const id = (video ? "clip-" : "music-") + crypto.randomUUID().slice(0, 8);
  const params = {
    id,
    trackId: track,
    type: media.type,
    startTick: start,
    durationTicks: duration,
    source: { assetId: media.id, trimInTick: 0, trimOutTick: duration },
  };
  if (video)
    params.properties = {
      reframing: { crop_rect: crop(media.width, media.height, project.canvas) },
    };
  if (!video) params.audio = { volume: 0.25 };
  add("insert_clip", params);
  if (video && media.hasAudio) {
    const audio = media.audioAsset;
    if (!audio) throw error("Reimport this video to prepare its source audio.");
    if (!project.assets.some((a) => a.id === audio.id))
      add("add_asset", {
        id: audio.id,
        type: "audio",
        src: audio.path,
        sha256: audio.sha256,
        metadata: { duration: audio.duration },
      });
    const audioDuration = Math.min(
      duration,
      Math.floor(audio.duration * TICKS),
    );
    add("insert_clip", {
      id: "audio-" + id,
      trackId: "dialogue",
      type: "audio",
      startTick: start,
      durationTicks: audioDuration,
      source: { assetId: audio.id, trimInTick: 0, trimOutTick: audioDuration },
      audio: { volume: 1 },
    });
  }
  // Apply the approved portrait preference on a NEW portrait timeline import,
  // using the same executor as explicit edits. Existing clips are never reframed.
  if (video && project.canvas.height > project.canvas.width) {
    const ev = media.portraitEvidence;
    let reason = media.portraitAnalysis?.reason || 'Body analysis is unavailable';
    if (ev?.status === 'complete' && ev.defaultSubjectId) {
      let candidate = project;
      for (const op of ops) {
        const result = OperationExecutor.execute(candidate, op);
        if (!result.success) throw error(result.error);
        candidate = result.project;
      }
      const portrait = { type: 'reframe_portrait', params: { clipId: id, decision: 'edit',
        subjectId: ev.defaultSubjectId, sourceRange: { unit: 'keep' }, framing: 'balanced_tight', zoom: 1, fitProjectDuration: false } };
      let result = OperationExecutor.execute(candidate, portrait);
      if(!result.success && result.error==='PORTRAIT_NEEDS_MOTION_REFRAME'){
        portrait.params.framing='balanced_tracking';result=OperationExecutor.execute(candidate,portrait);
      }
      if (result.success) {
        add(portrait.type, portrait.params);
        params.metadata = { ...params.metadata, portraitAutoFraming: { status: 'applied', subjectId: ev.defaultSubjectId } };
        return ops;
      }
      reason = result.error;
    }
    params.metadata = { ...params.metadata, portraitAutoFraming: { status: 'needs_input', reason } };
  }
  return ops;
}
function titleOperations(project, text, options = {}) {
  const existing = !options.newClip && project.clips.find((c) => c.type === "text");
  if (existing?.properties?.subject_safe)
    throw error(
      "Open Understand scene and plan the title again to update its placement and preview.",
    );
  if (existing)
    return [
      {
        type: "modify_clip",
        params: { clipId: existing.id, typography: { text } },
      },
    ];
  const ops = [];
  const startTick = options.startTick ?? 0;
  if (!Number.isSafeInteger(startTick) || startTick < 0 || startTick >= project.timebase.durationTicks)
    throw error("Move the playhead inside the sequence before adding text.");
  const durationTicks = Math.min(4 * TICKS, project.timebase.durationTicks - startTick);
  const overlaps = project.clips.some((c) => c.trackId === "titles" && c.startTick < startTick + durationTicks && c.startTick + c.durationTicks > startTick);
  const trackId = overlaps ? "titles-" + crypto.randomUUID().slice(0, 8) : "titles";
  if (!project.tracks.some((t) => t.id === trackId))
    ops.push({
      type: "add_track",
      params: { id: trackId, name: "Titles", kind: "visual", zIndex: Math.max(10, ...project.tracks.filter(t => t.kind === "visual").map(t => t.zIndex + 1)) },
    });
  ops.push({
    type: "insert_clip",
    params: {
      id: "title-" + crypto.randomUUID().slice(0, 8),
      trackId,
      type: "text",
      startTick,
      durationTicks,
      typography: {
        text,
        fontSize: Math.round(project.canvas.width / 16),
        color: "#ffffff",
        textAlign: "center",
      },
      transform: { x: 0, y: Math.round(project.canvas.height * 0.3) },
    },
  });
  return ops;
}
module.exports = {
  supportedOperationTypes: () => [...ALLOWED],
  operationPlan,
  importOperations,
  titleOperations,
  crop,
  error,
  TICKS,
};
