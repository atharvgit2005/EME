/* Selected-clip controls. Direct changes use the same undoable commands as the timeline. */
(() => {
  const byId = (id) => document.getElementById(id);
  let renderedKey = "",
    current = null,
    blocked = false;
  let animationProperty = "transform.x";
  const value = (ticks) => Number((ticks / 120000).toFixed(6));
  const time = (ticks) =>
    typeof window.emeEditor?.timecode === "function"
      ? window.emeEditor.timecode(ticks / 120000)
      : clock(ticks / 120000);
  const attribute = (v) => escape(String(v));
  function numberField(
    id,
    label,
    initial,
    { min, max, step = "any", unit = "", readonly = false } = {},
  ) {
    return `<div class="field-row"><label for="${id}">${label}</label><input id="${id}" type="number" value="${attribute(initial)}" step="${step}"${min === undefined ? "" : ` min="${min}"`}${max === undefined ? "" : ` max="${max}"`}${readonly ? " readonly" : " data-edit-control"}>${unit ? `<span class="unit">${unit}</span>` : ""}</div>`;
  }
  function metadata(label, detail) {
    return `<div class="source-metadata"><span>${escape(label)}</span><span>${escape(detail)}</span></div>`;
  }
  function button(id, label, extra = "") {
    return `<button id="${id}" class="quiet" type="button" data-edit-control ${extra}>${label}</button>`;
  }
  function run(body) {
    return window.emeEditor.edit({ clipId: current.id, ...body });
  }
  function numeric(id) {
    const input = byId(id);
    if (!input.reportValidity() || input.value === "")
      throw Error(
        "Enter a value for " +
          (input.labels?.[0]?.textContent || "this field") +
          ".",
      );
    return Number(input.value);
  }
  function timing(
    id,
    actionName,
    field,
    convert = (s) => Math.round(s * 120000),
  ) {
    byId(id).onclick = () => {
      try {
        const ticks = convert(numeric(field));
        window.emeEditor.edit({
          action: actionName,
          clipId: current.id,
          [actionName === "trim_end" ? "endTick" : "startTick"]: ticks,
        });
      } catch (e) {
        toast(e.message);
      }
    };
  }
  function properties() {
    if (!current) return {};
    const result = {},
      t = current.transform || {},
      typo = current.typography || {};
    if (current.type !== "audio") {
      const transform = {};
      for (const [key, id, fallback, factor] of [
        ["x", "inspect-x", 0, 1],
        ["y", "inspect-y", 0, 1],
        ["scaleX", "inspect-scale-x", 1, 100],
        ["scaleY", "inspect-scale-y", 1, 100],
        ["rotation", "inspect-rotation", 0, 1],
        ["opacity", "inspect-opacity", 1, 100],
      ]) {
        const input = byId(id);
        if (input && input.value !== "") {
          const next = Number(input.value) / factor;
          if (next !== (t[key] ?? fallback)) transform[key] = next;
        }
      }
      if (Object.keys(transform).length) result.transform = transform;
    }
    if (current.type === "text") {
      const typography = {};
      for (const [key, id, fallback] of [
        ["text", "inspect-text", ""],
        ["fontSize", "inspect-font-size", 64],
        ["color", "inspect-color", "#ffffff"],
        ["textAlign", "inspect-align", "center"],
      ]) {
        const input = byId(id);
        if (!input) continue;
        const next = key === "fontSize" ? Number(input.value) : input.value;
        if (next !== (typo[key] ?? fallback)) typography[key] = next;
      }
      if (Object.keys(typography).length) result.typography = typography;
    }
    if (current.type === "audio" && byId("inspect-volume")?.value !== "") {
      const next = Number(byId("inspect-volume").value) / 100;
      if (next !== (current.audio?.volume ?? 1))
        result.audio = { volume: next };
    }
    return result;
  }
  function controls() {
    window.emeViewerControls?.render();
    if (!current) return;
    const busy = !!(state?.busy || working);
    const waiting = !!state?.proposal;
    for (const input of byId("inspector-content").querySelectorAll(
      "[data-edit-control]",
    ))
      input.disabled = blocked || busy || waiting;
    const remove = byId("inspect-delete");
    if (remove)
      remove.disabled =
        !!state?.project.tracks.find((t) => t.id === current?.trackId)
          ?.locked ||
        !!current?.metadata?.protected || current?.metadata?.editable === false ||
        busy ||
        waiting;
    const split = byId("inspect-split");
    if (split) {
      const at = window.emeTimeline.quantize(cursor * 120000);
      split.disabled ||= at <= current.startTick || at >= current.startTick + current.durationTicks;
    }
    const save = byId("inspect-save");
    if (save)
      save.disabled = save.disabled || !Object.keys(properties()).length;
    const clearKeys = byId("key-clear");
    if (clearKeys) clearKeys.disabled ||= !(state.project.animations || []).some(a => a.clipId === current?.id && a.property === byId("key-property").value);
    if (byId("mask-remove")) byId("mask-remove").disabled ||= !current.properties?.layer_mask;
    window.emeGroupControls?.controls(current,state.project);
    window.emeTransitionControls?.controls(current,state.project);
    window.emeAudioControls?.controls?.(current,state.project);
    window.emeColorControls?.controls?.(current,state.project);
    window.emeEffectControls?.controls?.(current,state.project);
  }
  function render() {
    window.emeViewerControls?.render();
    const project = state?.project;
    const clip = project?.clips.find((c) => c.id === selection);
    const content = byId("inspector-content"),
      empty = byId("inspector-empty");
    if (!content || !empty) return;
    if (!clip) {
      content.hidden = true;
      empty.hidden = false;
      current = null;
      renderedKey = "";
      return;
    }
    content.hidden = false;
    empty.hidden = true;
    const key = `${project.revision}:${clip.id}`;
    if (key === renderedKey) {
      controls();
      return;
    }
    renderedKey = key;
    current = clip;
    const track = project.tracks.find((t) => t.id === clip.trackId);
    const asset = project.assets.find(
      (a) => a.id === (clip.source?.assetId || clip.assetId),
    );
    const media = state.media.find((m) => m.id === asset?.id);
    const guarded = !!(
      clip.properties?.subject_safe || clip.properties?.face_safe?.required
    );
    const curved = !!clip.properties?.curved_typography;
    const locked = !!track?.locked;
    blocked = guarded || curved || locked || !!clip.metadata?.protected || clip.metadata?.editable === false;
    const label =
      clip.typography?.text ||
      asset?.metadata?.design?.title ||
      media?.name ||
      clip.metadata?.name ||
      clip.id;
    const t = clip.transform || {};
    const bounds = Math.max(project.canvas.width, project.canvas.height) * 4;
    const duration = value(project.timebase.durationTicks);
    let html = `<div class="inspector-title"><span>${escape(clip.type)} clip · ${escape(track?.name || clip.trackId)}</span><h3>${escape(label)}</h3><p>${time(clip.startTick)} — ${time(clip.startTick + clip.durationTicks)}</p></div>`;
    if (guarded) {
      const video = project.clips.find(
        (c) => c.id === clip.properties?.subject_safe?.videoClipId,
      );
      html += `<div class="inspector-note">This title has verified scene placement. Replan it to change the text, style, position or timing.${video?.source?.assetId ? '<br><button id="inspect-replan" class="text-button" type="button">Open scene placement ↗</button>' : ""}</div>`;
    } else if (curved)
      html +=
        '<div class="inspector-note">This clip uses generated curved typography. Replan its geometry before changing its text, style or timing.</div>';
    if (locked)
      html +=
        '<div class="inspector-note">This track is locked. Unlock it in the timeline header to edit or delete this clip.</div>';
    html += `<section class="inspector-section"><h4>Timing<span class="muted small">seconds</span></h4>
      ${numberField("inspect-start", "Move to", value(clip.startTick), { min: 0, max: duration, unit: "s" })}
      <div class="field-row"><span class="field-label">Keep source range</span>${button("inspect-move", "Move clip")}</div>
      ${numberField("inspect-trim-start", "Trim left edge", value(clip.startTick), { min: 0, max: duration, unit: "s" })}
      <div class="field-row"><span class="field-label">Keep right edge</span>${button("inspect-trim-start-apply", "Trim start")}</div>
      ${numberField("inspect-end", "Right edge", value(clip.startTick + clip.durationTicks), { min: 0, max: duration, unit: "s" })}
      <div class="field-row"><span class="field-label">Keep left edge</span>${button("inspect-trim-end", "Trim end")}</div>
      ${numberField("inspect-duration", "Duration", value(clip.durationTicks), { min: 0, max: duration, unit: "s" })}
      <div class="field-row"><span class="field-label">Set from clip start</span>${button("inspect-duration-apply", "Set length")}</div>
      ${clip.source?.assetId && asset?.type !== "image" ? metadata("Source in", time(clip.source.trimInTick || 0)) + metadata("Source out", time(clip.source.trimOutTick ?? (clip.source.trimInTick || 0) + clip.durationTicks)) : ""}
      ${asset?.type === "image" ? metadata("Source", "Still image · no temporal source range") : ""}
      <p class="small muted">Timing edits align to sequence frames. Linked source audio follows when linked editing is enabled.</p></section>
      <form id="inspector-properties">`;
    if (clip.type === "text") {
      const typo = clip.typography || {};
      html += `<section class="inspector-section"><h4>Text</h4><label for="inspect-text" class="sr-only">Title text</label><textarea id="inspect-text" rows="3" maxlength="150" data-edit-control required>${escape(typo.text || "")}</textarea>
        ${numberField("inspect-font-size", "Font size", typo.fontSize ?? 64, { min: 12, max: 300, step: 1, unit: "px" })}
        <div class="field-row"><label for="inspect-color">Fill color</label><input id="inspect-color" type="color" value="${attribute(/^#[a-f0-9]{6}$/i.test(typo.color || "") ? typo.color : "#ffffff")}" data-edit-control></div>
        <div class="field-row"><label for="inspect-align">Alignment</label><select id="inspect-align" data-edit-control>${["left", "center", "right"].map((align) => `<option value="${align}"${align === (typo.textAlign || "center") ? " selected" : ""}>${align[0].toUpperCase() + align.slice(1)}</option>`).join("")}</select></div>
        <div class="field-row"><label>Template</label><span class="small muted">${escape(typo.template || "basic")}${typo.fontPreset ? ` · ${escape(typo.fontPreset)}` : ""}</span></div>
        <p class="small muted">Curated Neon Pill / Kinetic templates, Font Packs &amp; VideoToolbox GPU export require <strong>EME Studio Desktop App</strong>.</p></section>`;
    }
    if (clip.type !== "audio")
      html += `<section class="inspector-section"><h4>Transform</h4>
      ${numberField("inspect-x", "Position X", t.x ?? 0, { min: -bounds, max: bounds, unit: "px" })}
      ${numberField("inspect-y", "Position Y", t.y ?? 0, { min: -bounds, max: bounds, unit: "px" })}
      ${numberField("inspect-scale-x", "Scale X", (t.scaleX ?? 1) * 100, { min: 5, max: 400, unit: "%" })}
      ${numberField("inspect-scale-y", "Scale Y", (t.scaleY ?? 1) * 100, { min: 5, max: 400, unit: "%" })}
      ${numberField("inspect-rotation", "Rotation", t.rotation ?? 0, { min: -360, max: 360, unit: "°" })}
      ${numberField("inspect-opacity", "Opacity", (t.opacity ?? 1) * 100, { min: 0, max: 100, unit: "%" })}
      <p class="small muted">Position is measured from the canvas center.</p></section>`;
    if (clip.type === "audio")
      html += `<section class="inspector-section"><h4>Audio</h4>${numberField("inspect-volume", "Volume", (clip.audio?.volume ?? 1) * 100, { min: 0, max: 200, unit: "%" })}<p class="small muted">100% is the source level. Export checks the final mix and output peaks.</p></section>`;
    html +=
      '<div class="inspector-actions"><button id="inspect-save" type="submit" class="primary" data-edit-control>Apply changes</button></div></form>';
    if (clip.type !== "audio")
      html += `<section class="inspector-section"><h4>Keyframes</h4>
        <div class="field-row"><label for="key-property">Property</label><select id="key-property" data-edit-control><option value="transform.x">Position X · px</option><option value="transform.y">Position Y · px</option><option value="transform.opacity">Opacity · 0–1</option><option value="transform.scale">Uniform scale · multiplier</option><option value="transform.scaleX">Scale X · multiplier</option><option value="transform.scaleY">Scale Y · multiplier</option><option value="transform.rotation">Rotation · degrees</option>${clip.properties?.layer_mask ? [["cx","Center X · 0–1"],["cy","Center Y · 0–1"],["width","Width · 0–2"],["height","Height · 0–2"],["feather","Feather · 0–0.5"]].map(([k,label])=>`<option value="properties.layer_mask.${k}">Mask ${label}</option>`).join("") : ""}</select></div>
        ${numberField("key-time", "Time in clip", Math.max(0, Math.min(value(clip.durationTicks), cursor - value(clip.startTick))), { min: 0, max: value(clip.durationTicks), unit: "s" })}
        ${numberField("key-value", "Value", t.x ?? 0, { min: -bounds, max: bounds })}
        ${window.emeCurveControls?.markup() || ""}
        <div class="field-row">${button("key-playhead", "Use playhead")}${button("key-save", "Set keyframe")}</div>
        <div id="key-list" class="keyframe-list"></div>
        ${button("key-clear", "Remove animation")}
        <p class="small muted">Times are relative to this clip. Values hold before the first and after the last keyframe. Removing animation restores the static transform. Uniform scale multiplies both axis scales; 1 means 100%. Rotation is clockwise in degrees.</p></section>`;
    if (clip.source?.assetId) {
      const counterpart = project.clips.find(
        (c) =>
          c.id !== clip.id &&
          c.source &&
          c.startTick === clip.startTick &&
          c.durationTicks === clip.durationTicks &&
          (c.source.trimInTick || 0) === (clip.source.trimInTick || 0) &&
          (clip.type === "video"
            ? c.type === "audio" &&
              c.source.assetId === clip.source.assetId + "-audio"
            : c.type === "video" &&
              clip.source.assetId === c.source.assetId + "-audio"),
      );
      html += `<section class="inspector-section"><h4>Source</h4>${metadata("Media", media?.name || asset?.id || "Unavailable")}${metadata("Clip ID", clip.id)}${media?.width ? metadata("Dimensions", `${media.width} × ${media.height}`) : ""}${metadata("Source link", counterpart ? (clip.type === "audio" ? "Video + source audio" : "Source audio available") : "No matching component")}</section>`;
    }
    if (clip.type !== "audio") {
      const m=clip.properties?.layer_mask || {shape:"rectangle",cx:.5,cy:.5,width:.65,height:.65,feather:0,invert:false};
      html += `<section class="inspector-section"><h4>Layer mask</h4><div class="field-row"><label for="mask-shape">Shape</label><select id="mask-shape" data-edit-control><option value="rectangle"${m.shape==='rectangle'?' selected':''}>Rectangle</option><option value="ellipse"${m.shape==='ellipse'?' selected':''}>Ellipse</option><option value="path"${m.shape==='path'?' selected':''}>Freeform path</option></select></div>
        ${[["cx","Center X"],["cy","Center Y"],["width","Width"],["height","Height"],["feather","Feather"]].map(([k,label])=>numberField('mask-'+k,label,m[k]*100,{min:k==='width'||k==='height'?1:0,max:k==='width'||k==='height'?200:k==='feather'?50:100,step:.1,unit:'%'})).join('')}
        <label class="field-row"><span>Invert mask</span><input id="mask-invert" type="checkbox"${m.invert?' checked':''} data-edit-control></label>
        <div class="field-row">${button("mask-apply","Apply mask")}${button("mask-remove","Remove mask")}</div><p class="small muted">Local canvas coordinates, before motion and transforms. Transparent areas reveal lower layers. Feather uses the shorter canvas dimension. Animate center, size and feather in Keyframes above. Shape, path points and inversion remain static. Choose Freeform path and Apply to convert the current shape; use viewer mask handles to edit points. Selecting another shape and applying replaces the path. Removing a mask also removes its mask keyframes.</p></section>
        <section class="inspector-section"><h4>Track stacking</h4><div class="field-row">${button("layer-up","Move track up")}${button("layer-down","Move track down")}</div><p class="small muted">Moves every clip on this track together. Higher tracks appear in front.</p></section>`;
    }
    html += window.emeGroupControls?.markup(clip,project) || "";
    html += window.emeTransitionControls?.markup(clip,project) || "";
    html += window.emeAudioControls?.markup(clip,project) || "";
    html += window.emeColorControls?.markup(clip,project) || "";
    html += window.emeEffectControls?.markup(clip,project) || "";
    html += `<section class="inspector-section"><h4>Clip actions</h4><div class="field-row">${button("inspect-split", "Split at playhead")}${button("inspect-delete", "Delete clip")}</div><p class="small muted">Deleting leaves other clips in place. Edits apply immediately. Use Undo to restore the previous version.</p></section>`;
    if (asset?.metadata?.design)
      html += `<section class="inspector-section"><h4>Design component</h4><button id="inspect-design" class="quiet" type="button">Edit design content and motion</button><p class="small muted">Rebuild this component through EME while preserving the rest of the sequence.</p></section>`;
    content.innerHTML = html;
    window.emeGroupControls?.mount(clip,project,run);
    window.emeTransitionControls?.mount(clip,project,run);
    window.emeAudioControls?.mount(clip,project,run);
    window.emeColorControls?.mount(clip,project,run);
    window.emeEffectControls?.mount(clip,project,run);
    if (byId("inspect-design"))
      byId("inspect-design").onclick = () => window.emeDesign?.edit(clip.id);
    timing("inspect-move", "move", "inspect-start");
    timing("inspect-trim-start-apply", "trim_start", "inspect-trim-start");
    timing("inspect-trim-end", "trim_end", "inspect-end");
    timing(
      "inspect-duration-apply",
      "trim_end",
      "inspect-duration",
      (s) => clip.startTick + Math.round(s * 120000),
    );
    byId("inspect-split").onclick = () =>
      run({ action: "split", atTick: Math.round(cursor * 120000) });
    byId("inspect-delete").onclick = () => run({ action: "delete" });
    byId("inspector-properties").onsubmit = (event) => {
      event.preventDefault();
      if (!event.currentTarget.reportValidity()) return;
      const changed = properties();
      if (Object.keys(changed).length)
        run({ action: "properties", ...changed });
    };
    byId("inspector-properties").oninput = controls;
    byId("inspector-properties").onchange = controls;
    if(byId("mask-apply")) {
      byId("mask-apply").onclick=()=>{try{const mask={shape:byId('mask-shape').value,invert:byId('mask-invert').checked};for(const k of ['cx','cy','width','height','feather'])mask[k]=numeric('mask-'+k)/100;const old=current.properties?.layer_mask;if(mask.shape==='path')mask.points=old?.shape==='path'?structuredClone(old.points):window.emeMaskGeometry.defaultPoints(old?.shape);run({action:'mask',mask});}catch(e){toast(e.message);}};
      byId("mask-remove").onclick=()=>run({action:'remove_mask'});
      byId("layer-up").onclick=()=>run({action:'reorder_layer',direction:'up'});
      byId("layer-down").onclick=()=>run({action:'reorder_layer',direction:'down'});
    }
    if (byId("key-property")) {
      const property = byId("key-property"), keyValue = byId("key-value");
      const curves = window.emeCurveControls?.mount();
      if(!Array.from(property.options).some(o=>o.value===animationProperty))animationProperty="transform.x";
      property.value = animationProperty;
      const fallback=()=>property.value.startsWith("properties.layer_mask.")?clip.properties.layer_mask[property.value.split(".").at(-1)]:t[property.value.split(".")[1]]??(property.value==="transform.opacity"||property.value.startsWith("transform.scale")?1:0);
      function refreshKeys() {
        const animation = (project.animations || []).find(a => a.clipId === clip.id && a.property === property.value);
        const keys = animation?.keyframes || [];
        const opacity = property.value === "transform.opacity", scale = property.value.startsWith("transform.scale"), rotation = property.value === "transform.rotation";
        const maskField=property.value.startsWith("properties.layer_mask.")?property.value.split(".").at(-1):null,sizeMask=["width","height"].includes(maskField);
        keyValue.min = maskField ? sizeMask ? 0.001 :0 : scale ? 0.01 : opacity ? 0 : rotation ? -36000 : -bounds;
        keyValue.max = maskField ? sizeMask?2:maskField==="feather" ? 0.5 :1 : scale ? 4 : opacity ? 1 : rotation ? 36000 : bounds;
        keyValue.step = maskField ? .001 : opacity || scale ? 0.01 : "any";
        keyValue.value = window.emeAnimationValue(clip, property.value, fallback());
        byId("key-list").innerHTML = keys.length ? keys.map((k, i) => `<div class="field-row"><button type="button" class="quiet" data-key-seek="${i}">${value(k.offsetTick)}s · ${k.value}</button><button type="button" class="quiet" data-edit-control data-key-delete="${i}" aria-label="Delete keyframe at ${value(k.offsetTick)} seconds">×</button></div>`).join("") : '<p class="small muted">No keyframes. Set a value at two different times to create motion.</p>';
        byId("key-list").querySelectorAll("[data-key-seek]").forEach(b => b.onclick = () => {
          const k = keys[Number(b.dataset.keySeek)];
          window.emePlayback?.pause(); seek(value(clip.startTick + k.offsetTick));
          byId("key-time").value = value(k.offsetTick); keyValue.value = k.value;
          curves?.set(k.easing,k.easingDomain);
        });
        byId("key-list").querySelectorAll("[data-key-delete]").forEach(b => b.onclick = () => run({ action: "delete_keyframe", property: property.value, offsetTick: keys[Number(b.dataset.keyDelete)].offsetTick }));
        controls();
        byId("key-clear").disabled ||= !keys.length;
      }
      property.onchange = () => { animationProperty = property.value; refreshKeys(); };
      byId("key-playhead").onclick = () => {
        byId("key-time").value = Math.max(0, Math.min(value(clip.durationTicks), cursor - value(clip.startTick)));
        keyValue.value = window.emeAnimationValue(clip, property.value, fallback());
      };
      byId("key-save").onclick = () => {
        try { run({ action: "set_keyframe", property: property.value, offsetTick: Math.round(numeric("key-time") * 120000), value: numeric("key-value"), easing: curves?.get() || "linear", ...(curves?.getDomain() ? {easingDomain:curves.getDomain()} : {}) }); }
        catch (e) { toast(e.message); }
      };
      byId("key-clear").onclick = () => run({ action: "remove_animation", property: property.value });
      refreshKeys();
    }
    if (byId("inspect-replan"))
      byId("inspect-replan").onclick = () => {
        const video = state.project.clips.find(
          (c) => c.id === current.properties.subject_safe.videoClipId,
        );
        if (video?.source?.assetId) window.emeScene?.open(video.source.assetId);
      };
    controls();
  }
  window.emeInspector = { render, updatePlayhead: controls };
})();
