// Browser gestures compile into ordinary review proposals. This module never commits.
const crypto = require("node:crypto");
const { OperationExecutor } = require("../engine/operations.js");
const { error, TICKS } = require("./plans.js");
const { visualBinding } = require("../scene/title-placement.js");

const FIELDS = {
  move_selection: ["clipIds", "deltaTicks", "targetTrackId"],
  delete_selection: ["clipIds"],
  duplicate_selection: ["clipIds", "deltaTicks"],
  move: ["startTick", "targetTrackId"],
  trim_start: ["startTick"],
  trim_end: ["endTick"],
  split: ["atTick"],
  delete: [],
  properties: ["typography", "transform", "audio"],
  track: ["trackId", "muted", "locked", "name"],
  add_track: ["kind", "name"],
  remove_track: ["trackId"],
  reorder_track: ["trackId", "direction"],
  duration: ["durationTicks"],
  set_keyframe: ["property", "offsetTick", "value", "easing", "easingDomain"],
  delete_keyframe: ["property", "offsetTick"],
  remove_animation: ["property"],
  set_transition: ["targetClipId", "durationTicks"],
  create_overlap_transition: ["targetClipId", "durationTicks", "crossfadeAudio"],
  remove_transition: [],
  set_clip_fades: ["fadeInTicks", "fadeOutTicks"],
  audio_keyframe: ["offsetTick", "volume"],
  audio_delete_keyframe: ["offsetTick"],
  audio_clear_envelope: [],
  audio_fades: ["fadeInTicks", "fadeOutTicks"],
  set_clip_effect: ["effectType", "parameters"],
  remove_clip_effect: ["effectType"],
  color_preset: ["presetId"],
  color_adjust: ["adjustments"],
  color_remove: [],
  mask: ["mask"],
  remove_mask: [],
  reorder_layer: ["direction"],
  group_layers: ["clipIds", "name"],
  ungroup_layers: ["groupId"],
  group_transform: ["groupId", "transform"],
};
function object(value, label) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype)
    throw error(`${label} must be an object.`);
}
function keys(value, allowed, label) {
  object(value, label);
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      throw error(`Unsupported ${label} field: ${key}.`);
}
function tick(value, label) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw error(`${label} must be a nonnegative integer number of ticks.`);
  return value;
}
function frameTick(project, value) {
  const { numerator: n, denominator: d } = project.timebase.fps;
  const index = Math.round((tick(value, "Time") * n) / (TICKS * d));
  return Math.round((index * TICKS * d) / n);
}
function finite(value, min, max, label) {
  if (!Number.isFinite(value) || value < min || value > max)
    throw error(`${label} must be between ${min} and ${max}.`);
}
function linkedClips(project, clip, enabled) {
  if (!enabled || !["video", "audio"].includes(clip.type) || !clip.source) return [clip];
  return require('../engine/clip-selection').resolve(project,[clip.id],{linked:true,groups:false,captions:false}).map(id=>project.clips.find(c=>c.id===id));
}
function assertAlignedTrim(project, clip, group) {
  const oneFrame=Math.ceil(TICKS*project.timebase.fps.denominator/project.timebase.fps.numerator);
  const sourceEnd=c=>c.source?.trimOutTick??((c.source?.trimInTick??0)+c.durationTicks);
  for(const c of group){
    if(c.id===clip.id)continue;
    const measuredTail=Math.abs(c.durationTicks-clip.durationTicks)<=oneFrame && sourceEnd(c)===knownSourceDuration(project,c) && sourceEnd(clip)===knownSourceDuration(project,clip);
    if(c.startTick!==clip.startTick || (c.durationTicks!==clip.durationTicks&&!measuredTail))throw error('Linked trim requires aligned timeline windows. These linked clips are offset or have different lengths; disable linked editing and trim each component explicitly.');
  }
}
function knownSourceDuration(project, clip) {
  const id = clip.source?.assetId;
  const asset = project.assets.find((a) => a.id === id);
  if (!asset) return null;
  let ticks = asset.metadata?.durationTicks ?? asset.durationTicks;
  if (!Number.isSafeInteger(ticks) && Number.isFinite(asset.metadata?.duration))
    ticks = Math.floor(asset.metadata.duration * TICKS);
  return Number.isSafeInteger(ticks) && ticks > 0 ? ticks : null;
}
function sourceLimit(project, clip) {
  if (!project.assets.some((a) => a.id === clip.source?.assetId))
    throw error("The clip source is unavailable.");
  const ticks = knownSourceDuration(project, clip);
  // Unknown media never acquires invented source handles.
  const original = project.clips.find((c) => c.id === clip.id) || clip;
  return Number.isSafeInteger(ticks) && ticks > 0
    ? ticks
    : (original.source.trimOutTick ??
        (original.source.trimInTick || 0) + original.durationTicks);
}
function checkSource(project, clip) {
  if(clip.type==='graphic'&&project.assets.find(a=>a.id===clip.source?.assetId)?.type==='image')return;
  if (!clip.source?.assetId) return;
  const start = clip.source.trimInTick || 0;
  const end = clip.source.trimOutTick ?? start + clip.durationTicks;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end - start !== clip.durationTicks ||
    end > sourceLimit(project, clip)
  )
    throw error(
      "The edit extends beyond available source footage or changes playback speed.",
    );
}
function propertyParams(project, clip, body) {
  const params = { clipId: clip.id };
  if (body.typography !== undefined) {
    if (clip.type !== "text")
      throw error("Typography controls apply to text clips.");
    keys(
      body.typography,
      ["text", "fontSize", "color", "textAlign"],
      "typography",
    );
    const t = body.typography;
    if (
      t.text !== undefined &&
      (typeof t.text !== "string" || !t.text.trim() || t.text.length > 150)
    )
      throw error("Enter title text up to 150 characters.");
    if (
      t.fontSize !== undefined &&
      (!Number.isInteger(t.fontSize) || t.fontSize < 12 || t.fontSize > 300)
    )
      throw error("Font size must be an integer from 12 to 300 px.");
    if (
      t.color !== undefined &&
      (typeof t.color !== "string" || !/^#[a-fA-F0-9]{6}$/.test(t.color))
    )
      throw error("Text color must use #RRGGBB.");
    if (
      t.textAlign !== undefined &&
      !["left", "center", "right"].includes(t.textAlign)
    )
      throw error("Choose left, center or right text alignment.");
    if (Object.keys(t).length) params.typography = structuredClone(t);
  }
  if (body.transform !== undefined) {
    if (clip.type === "audio")
      throw error("Audio clips have no visual transform.");
    keys(
      body.transform,
      ["x", "y", "scaleX", "scaleY", "rotation", "opacity"],
      "transform",
    );
    for (const [key, value] of Object.entries(body.transform)) {
      const range =
        key === "opacity"
          ? [0, 1]
          : key.startsWith("scale")
            ? [0.05, 4]
            : key === "rotation"
              ? [-360, 360]
              : [
                  -4 * Math.max(project.canvas.width, project.canvas.height),
                  4 * Math.max(project.canvas.width, project.canvas.height),
                ];
      finite(value, ...range, key);
    }
    if (Object.keys(body.transform).length)
      params.transform = structuredClone(body.transform);
  }
  if (body.audio !== undefined) {
    if (clip.type !== "audio")
      throw error(
        "Select the separate source-audio clip to adjust its volume.",
      );
    keys(body.audio, ["volume"], "audio");
    if (body.audio.volume !== undefined) {
      finite(body.audio.volume, 0, 2, "Volume");
      params.audio = { volume: body.audio.volume };
    }
  }
  if (Object.keys(params).length === 1)
    throw error("Choose a property to change.");
  return params;
}

function directEditOperations(project, body) {
  object(body, "Edit");
  if (
    !Number.isSafeInteger(body.baseRevision) ||
    body.baseRevision !== project.revision
  )
    throw error(
      "The project changed. Refresh the editor and retry this edit.",
      409,
    );
  if (!Object.hasOwn(FIELDS, body.action))
    throw error("Unsupported timeline action.");
  keys(
    body,
    ["baseRevision", "action", "clipId", "linked", ...FIELDS[body.action]],
    "edit",
  );
  if (body.linked !== undefined && typeof body.linked !== "boolean")
    throw error("Linked editing must be enabled or disabled.");
  const operations = [],
    add = (type, params) => operations.push({ type, params });
  let summary;
  if (["move_selection","delete_selection","duplicate_selection"].includes(body.action)) {
    const ids=require('../engine/clip-selection').resolve(project,body.clipIds,{linked:body.linked!==false});
    const clips=ids.map(id=>require('../engine/mutation-guards').assertClipEditable(project,id));
    const params={clipIds:body.clipIds,linked:body.linked!==false};
    if(body.action!=='delete_selection'){
      if(!Number.isSafeInteger(body.deltaTicks))throw error('Movement must be an integer number of ticks.');
      params.deltaTicks=clips.some(c=>c.type!=='audio')?Math.sign(body.deltaTicks)*frameTick(project,Math.abs(body.deltaTicks)):body.deltaTicks;
      if(clips.some(c=>c.startTick+c.durationTicks+params.deltaTicks>120*TICKS))throw error('Selection would exceed the 120 second project limit.');
    }
    if(body.targetTrackId!==undefined)params.targetTrackId=body.targetTrackId;
    if(body.action==='duplicate_selection')params.idMap=Object.fromEntries(ids.map(id=>[id,'clip_'+crypto.randomUUID()]));
    add(body.action.replace('_selection','_clips'),params);
    summary=`${body.action.split('_')[0]} ${ids.length} selected and linked clips.`;
  } else if (body.action === "add_track") {
    if (!["visual", "audio"].includes(body.kind)) throw error("Choose a visual or audio track.");
    if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 100) throw error("Track name must be 1–100 characters.");
    const id = "track-" + crypto.randomBytes(6).toString("hex"), zIndex = Math.max(-1, ...project.tracks.filter(t=>t.kind===body.kind).map(t=>t.zIndex)) + 1;
    add("add_track", {id,kind:body.kind,name:body.name.trim(),zIndex});
    summary = `Add ${body.kind} track: ${body.name.trim()}.`;
  } else if (body.action === "remove_track") {
    const track=project.tracks.find(t=>t.id===body.trackId);
    if (!track) throw error("Track not found.",404);
    add("remove_track", {trackId:track.id});
    summary = `Remove empty track ${track.name || track.id}.`;
  } else if (body.action === "reorder_track") {
    if (!["up", "down"].includes(body.direction)) throw error("Choose up or down.");
    const track=project.tracks.find(t=>t.id===body.trackId);
    if (!track || track.kind!=="visual") throw error("Choose a visual track to reorder.");
    const tracks=project.tracks.filter(t=>t.kind==="visual").sort((a,b)=>a.zIndex-b.zIndex), i=tracks.indexOf(track), other=tracks[i+(body.direction==="up"?1:-1)];
    if (!other) throw error("Track is already at that edge of the stack.");
    add("reorder_tracks", {trackOrders:[{trackId:track.id,zIndex:other.zIndex},{trackId:other.id,zIndex:track.zIndex}]});
    summary = `Move ${track.name || track.id} ${body.direction} in the layer stack.`;
  } else if (body.action === "track") {
    const track = project.tracks.find((t) => t.id === body.trackId);
    if (!track) throw error("Track not found.", 404);
    const params = { trackId: track.id };
    for (const key of ["muted", "locked"])
      if (body[key] !== undefined) {
        if (typeof body[key] !== "boolean")
          throw error(`${key} must be a boolean.`);
        params[key] = body[key];
      }
    if (body.name !== undefined) {
      if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 100) throw error("Track name must be 1–100 characters.");
      params.name=body.name.trim();
    }
    if (Object.keys(params).length === 1)
      throw error("Choose a track control to change.");
    add("set_track_state", params);
    summary = `Update ${track.name || track.id}: ${Object.entries(params)
      .filter(([k]) => k !== "trackId")
      .map(([k, v]) => k === "name" ? `name ${v}` : `${k} ${v ? "on" : "off"}`)
      .join(", ")}.`;
  } else if (body.action === "duration") {
    const durationTicks = frameTick(project, body.durationTicks);
    if (durationTicks <= 0 || durationTicks > 120 * TICKS)
      throw error(
        "Project length must be positive and no longer than 120 seconds.",
      );
    if (
      project.clips.some((c) => c.startTick + c.durationTicks > durationTicks)
    )
      throw error(
        "Trim or remove clips beyond the requested project end first.",
      );
    add("set_project_duration", { durationTicks });
    summary = `Set project length to ${(durationTicks / TICKS).toFixed(3)} seconds.`;
  } else {
    const clip = project.clips.find((c) => c.id === body.clipId);
    if (!clip) throw error("Clip not found.", 404);
    if (
      (clip.properties?.subject_safe || clip.properties?.face_safe?.required) &&
      body.action !== "delete"
    )
      throw error(
        "This title has verified scene placement. Open Understand scene to replan its text, position or timing; deleting the title is allowed.",
      );
    if (clip.properties?.curved_typography && body.action !== "delete")
      throw error(
        "Replan curved typography before changing its text, style or timing.",
      );
    const group = [
      "move",
      "trim_start",
      "trim_end",
      "split",
      "delete",
    ].includes(body.action)
      ? linkedClips(project, clip, body.linked !== false)
      : [clip];
    for (const c of group) {
      try { OperationExecutor.assertClipEditable(project,c); }
      catch (e) { throw error(e.code==='TRACK_LOCKED' ? "Unlock the clip's track before editing it." : e.message); }
    }
    const snap = (value) =>
      group.some((c) => c.type !== "audio")
        ? frameTick(project, value)
        : tick(value, "Time");
    const minDuration = group.some((c) => c.type !== "audio")
      ? Math.max(
          1,
          Math.floor(
            (TICKS * project.timebase.fps.denominator) /
              project.timebase.fps.numerator,
          ),
        )
      : 1;
    const name = clip.typography?.text?.replaceAll("\n", " ") || clip.id;
    const linked = group.length > 1 ? " and linked source audio" : "";
    switch (body.action) {
      case "group_layers": {
        if(!Array.isArray(body.clipIds) || !body.clipIds.includes(clip.id)) throw error("Include the selected visual layer in the group.");
        add("group_layers",{groupId:'group_'+crypto.randomUUID(),name:body.name || 'Layer group',clipIds:body.clipIds});
        summary=`Group ${body.clipIds.length} visual layers.`;break;
      }
      case "ungroup_layers":
      case "group_transform": {
        const layerGroup=(project.layerGroups || []).find(g=>g.id===body.groupId && g.clipIds.includes(clip.id));
        if(!layerGroup) throw error("The selected layer is not in this group.");
        if(body.action==='ungroup_layers') add('ungroup_layers',{groupId:layerGroup.id});
        else {
          const transform=body.transform;keys(transform,['x','y','scaleX','scaleY','rotation','opacity'],'group transform');
          for(const [key,value]of Object.entries(transform)){const scale=key.startsWith('scale'),bound=4*Math.max(project.canvas.width,project.canvas.height);finite(value,scale ? 0.01 :key==='opacity'?0:key==='rotation'?-36000:-bound,scale?4:key==='opacity'?1:key==='rotation'?36000:bound,key);}
          add('set_group_transform',{groupId:layerGroup.id,transform});
        }
        summary=`${body.action==='ungroup_layers'?'Ungroup':'Transform group'} ${layerGroup.name}.`;break;
      }
      case "set_clip_effect":
      case "remove_clip_effect": {
        add(body.action,{clipId:clip.id,effectType:body.effectType,...(body.action==='set_clip_effect'?{parameters:body.parameters}:{})});
        summary=`${body.action==='set_clip_effect'?'Set':'Remove'} ${body.effectType} on ${name}.`;break;
      }
      case "color_preset":
      case "color_adjust":
      case "color_remove": {
        if(clip.type!=='video')throw error('Select a video clip for color grading.');
        const {createPreset}=require('../engine/color-presets');
        if(body.action==='color_preset')add('attach_color_grade',{clipId:clip.id,grade:createPreset(body.presetId,'grade_'+crypto.randomUUID())});
        else if(body.action==='color_remove')add('remove_color_grade',{clipId:clip.id});
        else {object(body.adjustments,'Color adjustments');if(!clip.colorGrade)add('attach_color_grade',{clipId:clip.id,grade:createPreset('neutral','grade_'+crypto.randomUUID())});add('adjust_color_params',{clipId:clip.id,adjustments:body.adjustments});}
        summary=`${body.action==='color_remove'?'Remove':'Update'} color grade on ${name}.`;break;
      }
      case "create_overlap_transition":
      case "set_transition":
      case "remove_transition":
      case "set_clip_fades": {
        if(clip.type==='audio')throw error('Use the audio fade controls for audio clips.');
        if(body.action==='create_overlap_transition')add('create_overlap_transition',{clipId:clip.id,targetClipId:body.targetClipId,durationTicks:frameTick(project,body.durationTicks),crossfadeAudio:body.crossfadeAudio});
        else if(body.action==='set_transition')add('set_transition',{clipId:clip.id,targetClipId:body.targetClipId,durationTicks:frameTick(project,body.durationTicks)});
        else if(body.action==='remove_transition')add('remove_transition',{clipId:clip.id});
        else add('set_clip_fades',{clipId:clip.id,fadeInTicks:frameTick(project,body.fadeInTicks),fadeOutTicks:frameTick(project,body.fadeOutTicks)});
        summary=body.action==='create_overlap_transition'?`Create overlap and dissolve ${name} into ${body.targetClipId}.`:body.action==='set_clip_fades'?`Set visual fades on ${name}.`:body.action==='set_transition'?`Dissolve ${name} into ${body.targetClipId}.`:`Remove dissolve from ${name}.`;
        break;
      }
      case "audio_keyframe":
      case "audio_delete_keyframe":
      case "audio_clear_envelope":
      case "audio_fades": {
        if(clip.type!=="audio")throw error("Select an audio clip for gain automation.");
        const envelope=require('../engine/audio-envelope');
        let points=structuredClone(clip.audio?.volumeEnvelope||[]);envelope.validate(points,clip.durationTicks);
        if(body.action==='audio_fades')points=envelope.fades(clip.durationTicks,tick(body.fadeInTicks,'Fade in'),tick(body.fadeOutTicks,'Fade out'));
        else if(body.action==='audio_clear_envelope')points=[];
        else{
          const offsetTick=tick(body.offsetTick,'Time in clip');if(offsetTick>clip.durationTicks)throw error('Audio keyframe must be inside the clip.');
          const index=points.findIndex(p=>p.offsetTick===offsetTick);
          if(body.action==='audio_delete_keyframe'){if(index<0)throw error('No audio keyframe at that time.');points.splice(index,1);}
          else{finite(body.volume,0,2,'Envelope gain');const point={offsetTick,volume:body.volume};if(index<0)points.push(point);else points[index]=point;points.sort((a,b)=>a.offsetTick-b.offsetTick);}
        }
        envelope.validate(points,clip.durationTicks);add('set_audio_envelope',{clipId:clip.id,volumeKeyframes:points});summary=`Update gain automation on ${name}.`;break;
      }
      case "mask":
      case "remove_mask": {
        if (clip.type === "audio") throw error("Masks apply to visual layers.");
        const params = { clipId: clip.id };
        if (body.action === "mask") params.mask = require("../engine/layer-mask.js").validateMask(body.mask);
        add(body.action === "mask" ? "set_layer_mask" : "remove_layer_mask", params);
        summary = `${body.action === "mask" ? "Set" : "Remove"} editable mask on ${name}.`;
        break;
      }
      case "reorder_layer": {
        if (!["up", "down"].includes(body.direction) || clip.type === "audio") throw error("Choose up or down for a visual track.");
        const tracks = project.tracks.filter(t => t.kind === "visual").sort((a,b)=>a.zIndex-b.zIndex);
        if (new Set(tracks.map(t=>t.zIndex)).size !== tracks.length) throw error("Resolve duplicate visual track positions before reordering.");
        const at=tracks.findIndex(t=>t.id===clip.trackId), other=tracks[at+(body.direction==='up'?1:-1)];
        if (!other) throw error("This track is already at the edge of the stack.");
        add("reorder_tracks", { trackOrders: [{trackId:clip.trackId,zIndex:other.zIndex},{trackId:other.id,zIndex:tracks[at].zIndex}] });
        summary = `Move the entire ${tracks[at].name || clip.trackId} track ${body.direction}.`;
        break;
      }
      case "set_keyframe":
      case "delete_keyframe":
      case "remove_animation": {
        if (clip.type === "audio") throw error("Use audio envelope controls for audio clips.");
        if (clip.metadata?.protected || clip.metadata?.editable === false)
          throw error("This clip is protected from editing.");
        if (!["transform.x", "transform.y", "transform.opacity", "transform.scale", "transform.scaleX", "transform.scaleY", "transform.rotation", ...require("../engine/layer-mask.js").ANIMATION_PROPERTIES].includes(body.property))
          throw error("Manual native animation supports position, scale, rotation, opacity and mask geometry.");
        const channel = (project.animations || []).filter(a => a.clipId === clip.id && a.property === body.property);
        if (channel.length > 1) throw error("Duplicate animation channels must be repaired first.");
        if (body.action === "remove_animation") {
          if (!channel.length) throw error("This property has no animation.");
          add("remove_animation", { clipId: clip.id, property: body.property });
        } else {
          const offsetTick = frameTick(project, body.offsetTick);
          if (offsetTick > clip.durationTicks) throw error("Keyframe must be inside the clip duration.");
          let keyframes = structuredClone(channel[0]?.keyframes || []);
          const curves = require("../engine/animation-curves.js");
          if (Object.hasOwn(body, "easingDomain")) curves.validateDomain(body.easingDomain);
          if (keyframes.some(k => k.easing === "spring"))
            throw error("Spring easing requires the HyperFrames backend.");
          if (body.action === "set_keyframe") {
            const bound = 4 * Math.max(project.canvas.width, project.canvas.height);
            const scale = body.property.startsWith("transform.scale"), rotation = body.property === "transform.rotation";
            const maskField=body.property.startsWith('properties.layer_mask.')?body.property.split('.').at(-1):null;
            if(maskField){if(!clip.properties?.layer_mask)throw error('Apply a layer mask before animating it.');const size=['width','height'].includes(maskField);finite(body.value,size ? 0.001 :0,size?2:maskField==='feather' ? 0.5 :1,'Mask keyframe value');}
            else finite(body.value, scale ? 0.01 : body.property === "transform.opacity" ? 0 : rotation ? -36000 : -bound,
              scale ? 4 : body.property === "transform.opacity" ? 1 : rotation ? 36000 : bound, "Keyframe value");
            const previous = keyframes.find(k => k.offsetTick === offsetTick);
            const easing = body.easing ?? previous?.easing ?? "linear";
            if (!curves.validateEasing(easing) || easing === "spring") throw error("Choose a supported timing curve.");
            const easingDomain = body.easingDomain ?? (body.easing === undefined ? previous?.easingDomain : undefined);
            keyframes = keyframes.filter(k => k.offsetTick !== offsetTick);
            keyframes.push({ offsetTick, value: body.value, easing, ...(easingDomain ? {easingDomain} : {}) });
            keyframes.sort((a, b) => a.offsetTick - b.offsetTick);
            curves.validateKeyframes(keyframes, clip.durationTicks);
          } else {
            if (!keyframes.some(k => k.offsetTick === offsetTick)) throw error("No keyframe at this clip time.");
            keyframes = keyframes.filter(k => k.offsetTick !== offsetTick);
          }
          add(keyframes.length ? "animate_property" : "remove_animation",
            { clipId: clip.id, property: body.property, ...(keyframes.length ? { keyframes } : {}) });
        }
        summary = `${body.action.replaceAll("_", " ")} · ${name} · ${body.property}.`;
        break;
      }
      case "move": {
        const ids=require('../engine/clip-selection').resolve(project,[clip.id],{linked:body.linked!==false}),clips=ids.map(id=>project.clips.find(c=>c.id===id));
        const startTick=clips.some(c=>c.type!=='audio')?frameTick(project,body.startTick):tick(body.startTick,'Start time'),deltaTicks=startTick-clip.startTick;
        if(clips.some(c=>c.startTick+deltaTicks<0))throw error('The move starts before the timeline.');
        if(clips.some(c=>c.startTick+c.durationTicks+deltaTicks>project.timebase.durationTicks))throw error('The move exceeds the project end. Extend the project first.');
        add('move_clips',{clipIds:[clip.id],linked:body.linked!==false,deltaTicks,...(body.targetTrackId?{targetTrackId:body.targetTrackId}:{})});
        summary = `Move ${name}${linked} to ${(startTick / TICKS).toFixed(3)} seconds.`;
        break;
      }
      case "trim_start":
      case "trim_end": {
        assertAlignedTrim(project,clip,group);
        const edge =
          body.action === "trim_start"
            ? snap(body.startTick)
            : snap(body.endTick);
        for (const c of group) {
          const start = body.action === "trim_start" ? edge : c.startTick;
          const end =
            body.action === "trim_end" ? edge : c.startTick + c.durationTicks;
          if (end - start < minDuration || end > project.timebase.durationTicks)
            throw error("Keep at least one frame inside the project bounds.");
          if(c.type==='video'&&project.clips.some(cue=>cue.metadata?.captionSourceClipId===c.id&&(cue.startTick<start||cue.startTick+cue.durationTicks>end)))throw error('The trim leaves a source-caption cue outside its video. Replan or remove the affected cue first; word timing will not be invented.');
          const params = {
            clipId: c.id,
            newStartTick: start,
            newDurationTicks: end - start,
          };
          if (c.source?.assetId) {
            params.trimInTick = c.type==='graphic' && project.assets.find(a=>a.id===c.source.assetId)?.type==='image'
              ? 0 : (c.source.trimInTick || 0) + start - c.startTick;
            params.trimOutTick = params.trimInTick + params.newDurationTicks;
            checkSource(project, {
              ...c,
              startTick: start,
              durationTicks: params.newDurationTicks,
              source: {
                ...c.source,
                trimInTick: params.trimInTick,
                trimOutTick: params.trimOutTick,
              },
            });
          }
          add("trim_clip", params);
        }
        summary = `Trim the ${body.action === "trim_start" ? "start" : "end"} of ${name}${linked} to ${(edge / TICKS).toFixed(3)} seconds.`;
        break;
      }
      case "split": {
        const Split=require('../engine/clip-split'),ids=Split.targets(project,[clip.id],body.linked!==false);
        const at=ids.some(id=>project.clips.find(c=>c.id===id).type!=='audio')?frameTick(project,body.atTick):tick(body.atTick,'Split time');
        const plan=Split.plan(project,{clipIds:[clip.id],linked:body.linked!==false,splitTick:at});
        for(const id of plan.ids){const c=project.clips.find(c=>c.id===id);if(at-c.startTick<minDuration||c.startTick+c.durationTicks-at<minDuration)throw error('Place the playhead inside every linked clip, leaving at least one frame on each side.');}
        add('split_clips',{clipIds:[clip.id],linked:body.linked!==false,splitTick:at,idMap:Object.fromEntries(plan.ids.map(id=>[id,'clip_'+crypto.randomUUID()]))});
        summary = `Split ${name}${linked} at ${(at / TICKS).toFixed(3)} seconds.`;
        break;
      }
      case "delete":
        add("delete_clips",{clipIds:[clip.id],linked:body.linked!==false});
        summary = `Delete ${name}${linked}. Leave the remaining clips in place.`;
        break;
      case "properties":
        add("modify_clip", propertyParams(project, clip, body));
        summary = `Update ${name}'s ${["typography", "transform", "audio"].filter((k) => body[k] && Object.keys(body[k]).length).join(", ")}.`;
        break;
    }
  }
  let candidate = structuredClone(project);
  for (const operation of operations) {
    const result = OperationExecutor.execute(candidate, operation);
    if (!result.success) throw error(result.error);
    candidate = result.project;
  }
  if(body.action.startsWith("color_")){const grade=candidate.clips.find(c=>c.id===body.clipId)?.colorGrade;if(grade)require("../renderers/canonical-color-grade").validateSupportedGrade(grade);}
  for (const c of candidate.clips) {
    if (
      c.startTick + c.durationTicks > project.timebase.durationTicks &&
      body.action !== "duration"
    )
      throw error("The edit exceeds the project end.");
    checkSource(candidate, c);
  }
  const guarded = candidate.clips.filter(
    (c) => c.properties?.subject_safe || c.properties?.face_safe?.required,
  );
  if (guarded.length && visualBinding(candidate) !== visualBinding(project))
    throw error(
      "This edit would invalidate a title's verified scene placement. Delete that title, make the footage edit, then replan it through Understand scene.",
    );
  return { operations, summary };
}
module.exports = { directEditOperations };
