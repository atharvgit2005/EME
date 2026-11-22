# Editing Mechanics Engine

<img src="website/assets/eme-logo.svg" alt="EME logo" width="100">

EME combines a local video editor with a deterministic editing, rendering, audio,
and verification engine. Your local IDE agent supplies creative reasoning through
stdio MCP; no model API key is needed by the engine.

## EME Studio

```sh
npm start
```

Open **http://127.0.0.1:4720**. Import footage or try the generated sample, edit
the timeline, review IDE proposals, then export a verified MP4. Undo/redo and
revision history preserve earlier edits. Connect your IDE through the in-app MCP
configuration to submit conversational editing requests. Requests wait for the IDE
agent to read the inbox and propose a plan; Studio does not run a background model.
See [Studio setup, agent workflow, scope, and partner status](docs/studio/README.md).

The [edit workspace](docs/studio/EDITOR_WORKSPACE.md) adds a zoomable timeline,
playhead and snapping guides, draggable clips and trim edges, linked audio,
measured waveforms, multi-clip edits, track management and a numeric clip inspector.
Viewer handles position, proportionally scale and rotate static layers. Animated
masks with editable Bézier points, isolated layer groups, curve editing, clip fades, bounded cross dissolves,
audio gain envelopes and SDR color presets share the native editing contract. Direct edits apply immediately through validated engine commands with undo history.
IDE proposals require explicit review.

The optional [scene understanding prototype](docs/studio/SCENE.md) tracks a selected region with MobileSAM on MPS, preserves timestamped masks and uncertainty, and exposes the same evidence in Studio and the IDE.

The [shared design system](docs/studio/DESIGN_SYSTEM.md) lets the IDE request footage
lower thirds, title cards and statistic cards while EME measures text, plans layout
and compiles motion. Compare three style candidates using **Design** in the timeline,
then review and apply one. [Feedback and ranking](docs/studio/DESIGN_FEEDBACK.md)
recommend eligible designs using measured rules and explicit local preferences.
[Editable components](docs/studio/DESIGN_REVISIONS.md) support targeted content,
type, spacing, motion and hold revisions, within-style variants and parameter
preferences. Run `npm run demo:design` or `npm run demo:revisions` for generated-media examples.

Optional [TigerGraph design memory](docs/studio/TIGERGRAPH.md) links candidates,
parameters, component revisions and explicit feedback. The IDE retrieves related
examples with `eme_studio_get_design_memory`; local editing works without a graph
connection. Live sync, revisions, feedback, export and MCP retrieval passed on
Savanna 4.2.5. Start the configured local connection with
`node --env-file=.env.local bin/eme-studio.js`; the schema and configuration
template are included for other deployments.

The [hackathon demo](docs/studio/HACKATHON_DEMO.md) uses those observations to place
a title clear of the selected region, review the measured result and export it
with scene, font and collision checks. Both a local quick action and an IDE/MCP
proposal workflow are available.

This repository imports the audited `codex/eme-remediation` implementation and
additional source tools and experiments into a new eight-commit history on `main`.
See [source import notes](docs/import/README.md) for provenance and repository scope.
It preserves 120,000 integer
ticks/second, half-open intervals, OperationExecutor mutation ownership, engine Undo/Redo,
mandatory approval, immutable execution snapshots and guarded durable delivery publication.
See [engineering acceptance](docs/remediation/ACCEPTANCE.md) for evidence and limitations.

## Voice and workflow integrations

Studio includes reviewed Wispr voice requests with captured clip/playhead context
and optional viaSocket workflow events. API credentials are optional; **Try demo**
uses clearly labeled example text. Both adapters have automated mock coverage;
viaSocket webhook receipt and workflow validation are live-verified. Wispr awaits
API credentials. See [setup and submission scope](docs/studio/PARTNER_INTEGRATIONS.md).

## Runtime

Use Node **20.20.1 or later**, FFmpeg/ffprobe with H264/AAC support, FFmpeg
`colorspace` and `lut3d` filters, and `python3` with Pillow and LittleCMS2 for
still images and text/curved typography. Run `node bin/eme-studio.js --doctor`
to check the installed runtime. Verified here: Node 20.20.1, FFmpeg/ffprobe 9.0.2,
Python 3.15.0, Pillow 12.3.0. No npm runtime dependencies were added. Fonts and referenced
media must exist locally; their physical hashes are verified. Catalog rights labels are
license declarations, not proof of clearance. Media libraries are not bundled in Git. Optional asset directories contain setup notes;
the candidate no longer mounts private absolute-path libraries from another checkout.

The verified native path does not require HyperFrames or network access. Legacy
HyperFrames demonstration tools have separate runtime requirements and may attempt
installation through npx; they are not part of the verified native delivery path.

## Local workflow

Start the MCP server with `node bin/eme-mcp.js`. Configure Antigravity using the
[local MCP guide](docs/remediation/MCP_WORKFLOW.md); existing IDE configuration is not
changed by this import.

1. Inspect context and renderer capabilities. Supply a schema-valid Creative Plan,
   OperationPlan or atomic operation through `eme_request_user_approval`.
2. Review the exact sealed execution in a separate terminal using
   `node bin/eme-confirm.js <request_id> approve`. Pending requests never grant tokens.
3. Execute once through `eme_execute_approved_plan` with the issued `approval_token`.
   Keep the returned `execution_id`.
4. Call `eme_render_and_verify` with **only** `executionId` and `outputDir`.
   The engine renders the committed snapshot, measures the final mux, verifies its
   manifest and promotes it only if every mandatory gate passes.
5. Read durable results through `eme_get_job_status` with `jobId`.

CLI equivalents after approval:

```sh
node bin/eme.js execute-approved --approval-token '<token>'
node bin/eme.js deliver-committed --execution-id '<execution_id>' --output-dir '/absolute/output'
node bin/eme.js delivery-status --job-id '<job_id>'
```

HTTP editing uses `/api/approval/request` and protected operation/Undo/Redo/color routes.
`POST /api/deliver` accepts `executionId` and `outputDir`; `/api/delivery/status?jobId=…`
reads the same native delivery state. See the guide for compatibility restrictions.
The same-user shell/PTY limitation remains: a local TTY is not physical-human authentication.

## Supported native rendering

Native output derives its size, frame rate, timeline, source trims, ordering, transforms,
text, supported effects, explicit audio clips and gain envelopes from the committed project.
Source regions must match the canvas aspect within integer-pixel rounding; incompatible
aspects require an explicit crop rather than stretching or letterboxing.
Query `eme_get_renderer_capabilities` for backend-specific contracts. Native effects include
invert, brightness/contrast factor, blur, radial lens correction and animated arc typography.
Generic x/y, axis/uniform scale, rotation and opacity animation supports linear,
hold, bounded easing and cubic Bézier curves. Rectangle/ellipse and closed freeform Bézier masks animate
center, size and feather with the same clip-local clock. Single-level contiguous
visual groups use an isolated RGBA surface, with parent opacity applied once.
Required face-safe placement needs
complete per-source annotations and measured raster bounds; unsupported combinations fail.

Source dialogue requires explicit audio clips or sealed `preserveSourceDialogue:true`
compilation intent. Optional `dialoguePeakControl` compiles an explicit peak-control profile
into approved canonical gain keyframes. Mastering never silently substitutes compression.
Final output must measure −14 LUFS ±1, true peak ≤−1 dBFS, zero clipped samples, and audio/video
sync within one output frame. Unavailable or invalid measurements cannot pass.

Video-clip SDR grades use the existing canonical Rec709 grade graph, bridged to
the managed sRGB working space through the same baked LUT in preview and export.
Original presets and numeric controls cover exposure, normalized warmth/tint and
primary adjustments. External LUT files, HDR/wide gamut, project-level grades,
general blend modes, arbitrary transitions, SVG-path typography and noncentral
anchors remain unsupported. Cross dissolves require opaque full-frame video and
a real overlap; the overlap tool currently supports the final adjacent pair.
Blur uses Gaussian sigma in project pixels before transforms, with premultiplied
alpha and transparent padded bounds. Masks clip the filtered result. Actual
preview/export comparisons cover video, text, transparent graphics and animated
scale/rotation; small codec/rasterization differences remain.
Create the project with its intended canvas/fps/duration before Creative Plan compilation;
profile mismatches fail rather than rendering a different requested deliverable.

## Bounded verification

```sh
npm run test:contracts
npm run test:portable
npm run test:approval
npm run test:native
npm run test:editor-core
```

These runners preserve raw TAP/JSON summaries under uniquely allocated OS temporary roots.
They use synthetic media and test-only automated PTYs, not genuine IDE inference or human
authentication. The native suite also exercises the actual production stdio entry point.
`schema/` hashes are checked against the historical baseline plus explicitly
declared contract evolution; frozen fixture hashes are retained. Never run the broad historical
`npm run test:legacy` command against valuable scratch/evidence directories without reviewing cleanup
and external-asset assumptions; historical milestones are not current acceptance evidence.

A deterministic local benchmark harness is available for the existing 1920x1080 before/after
fixture: `node scripts/benchmark-canonical-native.cjs /absolute/path/to/fixture.mp4`.
It writes a fresh temporary evidence directory. Its mock reasoning, automated PTY, supplied
annotations, technical QA and human-review status are explicitly distinguished.
