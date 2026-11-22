# Edit workspace

The web interface uses a media pool, a sequence viewer, a selected-clip inspector,
and a full-width timeline. The [reference study](EDITOR_REFERENCE_STUDY.md) records
the earlier interface sources and the later REA runtime observations from an
installed HyperFrames editor. Runtime findings and EME design choices are kept
separate; unobserved competitor behavior is not claimed.

Run `npm start` and open http://127.0.0.1:4720. Existing Studio projects and review
history are preserved. Import local media or load the generated sample.

## Working on the timeline

- Select a clip to inspect it; double-click to seek to its start. Drag its body to move it, or either edge to trim.
  These are ordinary trims: other clips stay in place. Source limits, track locks,
  collisions and project boundaries are checked before a proposal is created.
- Source audio stays linked by default. The chain button allows explicitly separate
  edits. Matching imported AV components with a proven source-tail difference of up
  to one sequence frame remain linked. Larger differences are not silently paired.
- Use the ruler to seek, or enter `HH:MM:SS:FF` in the timeline's timecode field and
  press Enter. Display uses non-drop-frame numbering at the sequence frame rate.
- Use Split at playhead, the blade tool, or Cmd/Ctrl+B (also Cmd/Ctrl+K). Deleting
  leaves the other clips in place. Split and delete include linked source audio. A paired split gives each new video
  half its matching audio half and rebinds whole source-caption cues. A cut through
  a caption phrase requires replanning instead of inventing new words or timings.
- Snapping aligns edges with the playhead and other clip boundaries and shows an
  alignment guide. Toggle it with S. Zoom and Fit change only the viewport.
- Shift/Cmd/Ctrl-click selects multiple clips; Cmd/Ctrl+A selects the timeline.
  Drag selected clips together, delete the dependency set, group contiguous visual
  layers, or duplicate eligible ordinary clips with Cmd/Ctrl+D. Linked audio,
  source captions and whole groups move together. Locked/protected dependencies
  reject the complete edit. Grouped and evidence-bound layers require replanning
  before duplication.
- **Tracks** (or double-click a track name) adds, renames and reorders visual
  tracks, toggles locks/output, and removes empty unlocked tracks. Reordering
  respects group contiguity and protected compositions.
- Track headers separate edit locks from output mute. Drag the timeline's top
  divider, or focus it and use Up/Down, to resize the working area.
- Click **Sequence 01** to extend the sequence. Trim clips beyond a proposed end
  before shortening it. Studio retains its two-minute export limit.

Gestures, inspector controls, imports, new text and undo/redo apply immediately as
browser-authenticated commands, with revision and source validation and undo history.
Video/audio imports append and extend the sequence up to two minutes; a media
drop uses the drop time. PNG/JPEG/WebP stills are oriented, color-normalized and
placed at the playhead with aspect preserved and an editable duration. Animated
image files are rejected explicitly, without discarding their extra frames. Add text creates a new title at the playhead. Overlapping new titles use
a separate visual track. IDE, scene and design proposals still open **Review** and
must be approved or dismissed before direct edits continue. The legacy proposal API
remains available; agents cannot call the direct command route with agent credentials.

## Inspector and preview

The inspector separates timeline start/end from source in/out. Numeric alternatives
are available for moving, trimming, duration, text styling, position, scale,
rotation, opacity and audio volume. Guarded scene titles require replanning via
**Understand scene**; edits that would invalidate their evidence are blocked.

Click a media thumbnail to preview its original source. **Timeline** previews the
assembled edit; **Export** shows the latest checked MP4 and labels older revisions.
The sequence clock advances across gaps, synchronizes video and audio components,
and stops at the sequence end. Frame stepping and exact timecode seeking are
available without changing the project. Frame-boundary seeks enter the intended
frame by a small browser-clock offset; source/crop time remains canonical.
Rotated/VFR SDR phone footage uses an upright lossless editing copy with an
explicit original-frame map and preserved color transfer/primaries. Unknown color
metadata uses recorded assumptions; HDR/wide-gamut conversion remains unsupported.

Audio waveforms are measured from the imported source: mono PCM at 1 kHz, with
50 ms peak bins and a 120-second cap. They are display data, not loudness or true-peak
meters. Source checks run before and after extraction. Video thumbnails repeat the
source poster; they are not per-frame filmstrip samples.

Timeline preview composites the active visual layers with shared curve, mask,
transition and group math. SDR footage is normalized through hash-bound proxies;
color grades use the same baked processing in preview and export. Text uses native
rasterized glyphs. Real browser/MP4 frame comparisons cover the supported paths;
preview is still subject to scaling, codec and browser differences. Gaussian blur
uses radius as standard deviation in project pixels before transforms. Its native
path uses premultiplied alpha and transparent padding; masks clip the filtered
result. Video, text, transparent graphics, scaled/rotated animation and a 150%
viewer size are covered by real render comparisons.

**Transform** in the viewer enables direct position, proportional scale and
rotation handles for an ordinary static layer. Shift constrains movement/snaps
rotation; Escape cancels the draft. Animated layers use the Keyframes inspector;
group members use group transform controls. These limits prevent a gesture from
silently rewriting animation or a protected placement.

**Mask** in the viewer edits an existing static rectangle/ellipse or closed
freeform Bézier mask in the layer's local coordinates, including rotated/scaled
layers. Rectangle/ellipse masks use center and corner handles. Freeform paths
use anchor and tangent handles; double-click an edge or use **Add point after**
to subdivide it without changing the curve. **Delete point** reconnects adjacent
knots; **Corner** collapses tangents and **Smooth once** aligns them once. Later
tangent drags remain independent. It is mutually exclusive with Transform. Escape, selection changes,
undo/redo and viewport changes cancel an unfinished drag. Animated, grouped and
evidence-bound masks use their dedicated controls or require replanning.

The inspector also provides:

- Curve/keyframe editing for position, scale, rotation, opacity and mask geometry.
  Destination-key easing describes the interval leading to that key. Trim/split
  retains a sliced easing domain instead of inventing a new motion curve.
- Rectangle/ellipse and closed freeform masks with normalized local center, size,
  feather and optional inversion. Masks multiply source alpha before transforms.
  Center, size and feather can animate; shape, inversion and path vertices/topology
  remain static. Freeform paths use even-odd fill and 3–32 cubic knots. Anchors
  are bounded to the mask box; tangents may extend from −2 to 3 in box coordinates.
  Insertion beyond the box is refused rather than clamping and changing the curve.
  Curve subdivision, raster work and animated-frame budgets are bounded. This is
  one closed path per layer, not a multi-contour pen/roto system.
- Single-level isolated groups with static parent position, scale, rotation and
  opacity. Ungroup requires an identity parent transform; reset explicitly first.
- Visual edge fades and explicit cross dissolves. The create-overlap action is
  limited to the final adjacent video pair, preserves source windows, shifts
  linked audio/captions, and can compose an audio crossfade with existing envelopes.
- Original video color presets and numeric SDR grade controls. HDR, external LUTs,
  skin protection, unresolved grade references and project-level grades are rejected.
- Supported invert/brightness/contrast/Gaussian blur effect controls that update or remove one
  effect without accumulating duplicates or erasing unrelated effects.
- Clip-local linear audio gain keys and fades. Web Audio supports gains above
  100%; the timeline is **pre-master**. Export mastering can change global level,
  while its loudness, peak and clipping checks remain mandatory.

Export displays actual job phases and elapsed time. Cancel terminates the owned
render process group; failures and interrupted jobs preserve earlier outputs.
After restart, only published artifacts with valid manifests and QA evidence are
recovered as successful. Failed QA retains measured diagnostics while discarding
unpublished media; it does not replace the last good output. The default export deadline is 30 minutes and is
configurable from the Studio CLI.

## Validation

`npm run test:editor-core` runs the bounded curve/mask/group/transition/color/blur,
audio, selection, source-binding, image-import, track, export and packaging
regressions. It preserves raw evidence under a fresh temporary directory.

`npm test` includes source-bound direct-edit tests, real waveform extraction,
browser authority checks, linked trim/split and undo integration, and the existing
native render/delivery suites.

For actual pointer verification, with an existing Playwright or playwright-core
installation and Chrome:

```sh
EME_PLAYWRIGHT_ROOT=/path/to/package-root node scripts/verify-editor-browser.cjs
```

The script creates an isolated Studio workspace and actual FFmpeg fixture, drags
the clip body and both edges using browser mouse inputs, verifies immediate commits with undo history and checks linked source/timeline geometry. It
cleans up its browser and server. See the script for runtime overrides; no browser
dependency is added to normal Studio startup or the default CI suite.

Multicam, nested sequences/groups, animated path vertices, multi-contour masks,
arbitrary blend modes,
full object-attached typography and eye-contact synthesis are not complete editor
workflows. Core ripple/roll/slip operations are separate from the bounded manual
trim controls. Source audio and image libraries are user-supplied; the engine is
not a bundled professional media library or a trained motion-design model.
