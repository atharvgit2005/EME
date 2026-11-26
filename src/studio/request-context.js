"use strict";
const Selection = require("../engine/clip-selection");

function requestContext(body, project) {
  const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
  if (body.baseRevision !== undefined && body.baseRevision !== project.revision)
    fail("The timeline changed while this request was drafted. Review the text and use current context before sending.", 409);
  const selection = body.selection ?? null;
  if (selection !== null && (typeof selection !== "string" || !project.clips.some(c => c.id === selection)))
    fail("The selected clip no longer exists. Review the request and select a current clip.", 409);
  const explicit = body.selectedClipIds !== undefined;
  if (explicit && !Number.isSafeInteger(body.baseRevision)) fail("Captured selections require a timeline revision.");
  const selectedClipIds = explicit ? body.selectedClipIds : (selection ? [selection] : []);
  const validIds = ids => Array.isArray(ids) && ids.length <= 500 && ids.every(id => typeof id === "string") && new Set(ids).size === ids.length;
  if (!validIds(selectedClipIds)) fail("Select up to 500 distinct clip IDs.");
  if (selectedClipIds.some(id => !project.clips.some(c => c.id === id))) fail("A selected clip no longer exists. Refresh the request context.", 409);
  if ((selection !== null && !selectedClipIds.includes(selection)) || (selectedClipIds.length && selection === null)) fail("The primary clip and selected clips disagree. Refresh the request context.", 409);
  const linkedEditing = body.linkedEditing ?? true;
  if (typeof linkedEditing !== "boolean") fail("Linked editing must be a boolean.");
  let resolvedClipIds;
  try { resolvedClipIds = selectedClipIds.length ? Selection.resolve(project, selectedClipIds, { linked: linkedEditing }) : []; }
  catch (cause) { fail(cause.message, 409); }
  if (body.resolvedClipIds !== undefined && (!validIds(body.resolvedClipIds) || body.resolvedClipIds.length !== resolvedClipIds.length || body.resolvedClipIds.some(id => !resolvedClipIds.includes(id))))
    fail("The linked selection changed. Refresh the request context before sending.", 409);
  const playheadTick = body.playheadTick ?? null;
  if (playheadTick !== null && (!Number.isSafeInteger(playheadTick) || playheadTick < 0 || playheadTick > project.timebase.durationTicks))
    fail("The request playhead is outside the timeline.");
  const inputSource = body.inputSource ?? "typed";
  if (!["typed", "wispr", "voice-demo", "desktop-ui"].includes(inputSource)) fail("Unknown request input source.");
  return { selection, selectedClipIds: [...selectedClipIds], resolvedClipIds, linkedEditing, playheadTick, inputSource, revision: project.revision };
}

module.exports = { requestContext };
