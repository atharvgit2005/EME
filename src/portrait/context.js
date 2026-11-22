// The executor keeps every measurement. Agents need exact IDs and coverage,
// without filling their context with thousands of landmark rows.
function ranges(frames) {
  const out = [];
  for (const n of frames) {
    if (out.length && out.at(-1)[1] === n) out.at(-1)[1] = n + 1;
    else out.push([n, n + 1]);
  }
  return out;
}
function summary(e) {
  if (!e) return undefined;
  const subjects = Object.fromEntries(Object.entries(e.subjects || {}).map(([id, rows]) => {
    const coverage = ranges(rows.map(r => r.frame));
    return [id, { observedFrames: rows.length, faceObservedFrames: rows.filter(r=>r.face).length, faceFrameRanges: ranges(rows.filter(r=>r.face).map(r=>r.frame)).slice(0,100), sourceFrameRanges: coverage.slice(0, 100), rangesTruncated: coverage.length > 100 }];
  }));
  return { summaryOnly: true, sourceSha256: e.sourceSha256, status: e.status, reason: e.reason || e.selectionReason,
    width: e.width, height: e.height, fps: e.fps, frameCount: e.frameCount, variableFrameRate: e.variableFrameRate,
    defaultSubjectId: e.defaultSubjectId, subjects, normalization:normalizationSummary(e.normalization),
    note: 'Half-open source frame ranges. Full measurements stay in EME. A range is usable only if every requested frame is covered by the selected subject; do not infer coverage beyond truncated ranges.' };
}
function normalizationSummary(n){return n?{summaryOnly:true,originalSha256:n.original.sha256,originalFrameCount:n.original.frameCount,originalRotationDegrees:n.original.rotationDegrees,originalVariableFrameRate:n.original.variableFrameRate,editableFrameCount:n.frameCount,fps:n.fps,sourceRangeUnits:n.sourceRangeUnits}:undefined;}
function projectContext(project) {
  return { ...project, clips:project.clips?.map(c=>{const t=c.properties?.reframing?.crop_track;return t?{...c,properties:{...c.properties,reframing:{...c.properties.reframing,crop_track:{summaryOnly:true,source_sha256:t.source_sha256,frameCount:t.frames.length,sourceFrameRanges:ranges(t.frames.map(r=>r.frame)).slice(0,100)}}}}:c;}), assets: project.assets.map(a => a.metadata?.portraitEvidence ?
    { ...a, metadata: { ...a.metadata, normalization:normalizationSummary(a.metadata.normalization),portraitEvidence: summary(a.metadata.portraitEvidence) } } : a) };
}
function mediaContext(media) { return media.map(m => m.portraitEvidence ? { ...m, normalization:normalizationSummary(m.normalization),portraitEvidence: summary(m.portraitEvidence) } : m); }
module.exports = { summary, projectContext, mediaContext };
