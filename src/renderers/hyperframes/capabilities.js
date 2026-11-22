/**
 * HyperFrames Renderer Capability Descriptor & Validator
 */

const SUPPORTED_CAPABILITIES = {
  formats: ['mp4', 'webm'],
  mediaTypes: ['text', 'graphic', 'video', 'audio'],
  blendModes: ['difference', 'multiply', 'screen', 'overlay', 'normal'],
  filters: ['invert', 'contrast', 'brightness', 'blur'],
  // Explicit-overlap, full-frame opaque video dissolves. No implicit source handles.
  transitions: ['cross_dissolve'],
  properties: [
    'transform.x',
    'transform.y',
    'transform.scale',
    'transform.scaleX',
    'transform.scaleY',
    'transform.opacity',
    'transform.rotation',
    'opacity',
    'scale',
    'x',
    'y'
  ],
  easings: ['linear', 'power2.out', 'power3.out', 'easeIn', 'easeOut', 'easeInOut', 'spring']
};

class HyperFramesCapabilities {
  static getSupported() {
    return SUPPORTED_CAPABILITIES;
  }

  /**
   * Validate that all project features are executable by the HyperFrames adapter.
   */
  static validate(project) {
    const errors = [];

    if (!project || !Array.isArray(project.clips)) {
      return { supported: false, errors: ['Valid canonical clips required'] };
    }

    if((project.layerGroups||[]).length)errors.push('Layer groups require native isolated compositing');
    const incomingTransitions = new Set();
    for (const clip of project.clips) {
      if (!SUPPORTED_CAPABILITIES.mediaTypes.includes(clip.type)) {
        errors.push(`Unsupported clip type: "${clip.type}" in clip "${clip.id}"`);
      }

      if (clip.properties?.curved_typography || clip.properties?.optical_distortion || clip.properties?.reframing || clip.properties?.face_safe || clip.properties?.render_font || clip.properties?.layer_mask !== undefined || clip.properties?.opacity_fades !== undefined) errors.push(`Unsupported native-only canonical payload in ${clip.id}`);
      if (Array.isArray(clip.effects)) {
        for (const effect of clip.effects) {
          if (effect.type === 'transition') {
            validateDissolve(project, clip, effect, errors, incomingTransitions);
            continue;
          }
          if (!['blendMode', ...SUPPORTED_CAPABILITIES.filters].includes(effect.type)) errors.push(`Unsupported effect ${effect.type} in ${clip.id}`);
          if (effect.type === 'blendMode') {
            const mode = effect.parameters && effect.parameters.mode;
            if (mode && !SUPPORTED_CAPABILITIES.blendModes.includes(mode)) {
              errors.push(`Unsupported blendMode "${mode}" in clip "${clip.id}"`);
            }
          }
        }
      }
    }

    if (Array.isArray(project.animations)) {
      for (const anim of project.animations) {
        if (['transform.scale','scale'].includes(anim.property)) {
          const clip=project.clips.find(c=>c.id===anim.clipId);
          if ((clip?.transform?.scaleX ?? 1)!==1 || (clip?.transform?.scaleY ?? 1)!==1 || project.animations.some(a=>a.clipId===anim.clipId && ['transform.scaleX','transform.scaleY'].includes(a.property)))
            errors.push(`Combined uniform and axis scale requires the native renderer in clip "${anim.clipId}"`);
        }
        if (!SUPPORTED_CAPABILITIES.properties.includes(anim.property)) {
          errors.push(`Unsupported animated property "${anim.property}" in clip "${anim.clipId}"`);
        }
        if (Array.isArray(anim.keyframes)) {
          for (const kf of anim.keyframes) {
            if (kf.easingDomain !== undefined) errors.push(`Sliced easing domains require the native renderer in clip "${anim.clipId}"`);
            if (kf.easing && !SUPPORTED_CAPABILITIES.easings.includes(kf.easing)) {
              errors.push(`Unsupported easing curve "${kf.easing}" in clip "${anim.clipId}"`);
            }
          }
        }
      }
    }

    return {
      supported: errors.length === 0,
      errors
    };
  }
}

// A dissolve consumes an overlap already present on the timeline. Adjacent or
// centered-handle edits must first be scheduled explicitly; this backend never
// extends source ranges or repeats frames to manufacture a transition.
function validateDissolve(project, outgoing, effect, errors, incomingTransitions) {
  const p = effect.parameters || {};
  const target = project.clips.find(c => c.id === p.targetClipId);
  const fail = detail => errors.push(`Unsupported transition in ${outgoing.id}: ${detail}`);
  if (p.transitionType !== 'cross_dissolve' || (p.alignment && p.alignment !== 'overlap'))
    return fail('only cross_dissolve with explicit overlap alignment is supported');
  if (!target || target === outgoing) return fail('a distinct target clip is required');
  if (Object.keys(p).some(k => !['transitionType', 'alignment', 'durationTicks', 'targetClipId'].includes(k)))
    return fail('unknown transition parameters');
  if ([outgoing, target].some(c => typeof c.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(c.id) || project.clips.filter(o => o.id === c.id).length !== 1))
    return fail('transition clip IDs must be unique CSS-safe identifiers');
  const lower = (project.tracks || []).find(t => t.id === outgoing.trackId);
  const upper = (project.tracks || []).find(t => t.id === target.trackId);
  if (outgoing.type !== 'video' || target.type !== 'video' || !lower || !upper ||
      lower.kind !== 'visual' || upper.kind !== 'visual' || lower.muted || upper.muted ||
      !Number.isInteger(lower.zIndex) || !Number.isInteger(upper.zIndex) || upper.zIndex <= lower.zIndex)
    return fail('opaque full-frame videos require distinct unmuted visual tracks, incoming above outgoing');
  if (project.clips.some(c => {
    const tr = (project.tracks || []).find(t => t.id === c.trackId);
    return c !== outgoing && c !== target && c.type !== 'audio' && tr && !tr.muted &&
      tr.zIndex >= lower.zIndex && tr.zIndex <= upper.zIndex &&
      c.startTick < outgoing.startTick + outgoing.durationTicks && c.startTick + c.durationTicks > target.startTick;
  })) return fail('another visual layer interferes with the dissolve stack');
  if (!Number.isSafeInteger(p.durationTicks) || p.durationTicks <= 0 ||
      ![outgoing, target].every(c => Number.isSafeInteger(c.startTick) && c.startTick >= 0 && Number.isSafeInteger(c.durationTicks) && c.durationTicks > 0) ||
      p.durationTicks > Math.min(outgoing.durationTicks, target.durationTicks) ||
      target.startTick <= outgoing.startTick ||
      target.startTick !== outgoing.startTick + outgoing.durationTicks - p.durationTicks)
    return fail('duration must exactly match a positive, existing timeline overlap');
  if ((outgoing.effects || []).filter(e => e.type === 'transition').length !== 1 || incomingTransitions.has(target.id))
    return fail('only one incoming and outgoing dissolve per clip is supported');
  if (!Number.isSafeInteger(project.timebase?.durationTicks) || target.startTick + target.durationTicks > project.timebase.durationTicks)
    return fail('the complete transition must fit the project duration');
  const nextTransition = (target.effects || []).find(e => e.type === 'transition');
  if (nextTransition && target.startTick + target.durationTicks - nextTransition.parameters?.durationTicks < outgoing.startTick + outgoing.durationTicks)
    return fail('chained dissolve windows must not overlap');
  incomingTransitions.add(target.id);
  for (const c of [outgoing, target]) {
    const tr = c.transform || {};
    if ((tr.x || 0) !== 0 || (tr.y || 0) !== 0 || (tr.rotation || 0) !== 0 ||
        (tr.scaleX ?? 1) !== 1 || (tr.scaleY ?? 1) !== 1 || (tr.scale ?? 1) !== 1 || (tr.opacity ?? 1) !== 1 ||
        (c.effects || []).some(e => !['transition', 'brightness', 'contrast', 'invert'].includes(e.type)) ||
        (project.animations || []).some(a => a.clipId === c.id))
      fail(`${c.id} must have full-frame opaque coverage and no competing animation`);
    const source = c.source;
    const asset = (project.assets || []).find(a => a.id === source?.assetId);
    if (asset?.metadata?.hasAlpha === true) fail(`${c.id} has an alpha channel; opaque video is required`);
    const trimIn = source?.trimInTick ?? 0;
    const trimOut = source?.trimOutTick ?? trimIn + c.durationTicks;
    const available = asset?.metadata?.durationTicks ?? asset?.durationTicks ??
      (Number.isFinite(asset?.metadata?.duration) ? Math.floor(asset.metadata.duration * 120000) : null);
    if (!asset || asset.type !== 'video' || !Number.isSafeInteger(trimIn) || trimIn < 0 ||
        !Number.isSafeInteger(trimOut) || trimOut - trimIn !== c.durationTicks ||
        !Number.isSafeInteger(available) || available < trimOut)
      fail(`${c.id} needs a verified video source range covering its complete clip duration`);
  }
}

module.exports = {
  HyperFramesCapabilities,
  SUPPORTED_CAPABILITIES
};
