# Executable portrait edits

`reframe_portrait` is a native OperationExecutor operation, accepted by Studio proposals. Models select source units, subject and intent; EME computes the crop and source frames. The optional local CPU analyzer now produces body observations automatically for newly uploaded footage. This is a perception-and-execution pipeline, not a claim that the language model learned pixel geometry.

## Install and use automatic analysis

From the EME directory, run `python3.12 scripts/setup-portrait.py` once. It installs pinned dependencies into `.eme/portrait-runtime` and downloads the checksum-verified MediaPipe full pose and face models. FFmpeg and ffprobe must be on PATH. This installation needs neither Colab nor an LLM or GPU. `node bin/eme-portrait.js doctor` reports whether the runtime paths are configured.

Studio runs analysis during each new video upload, before adding it to the media inventory. The status line shows progress. The original video bytes remain unchanged; results are cached by source bytes, worker, model, dependency specification and interpreter. The metadata includes source fps, actual decoded frame count, per-frame observations, missing frames, detected shot changes, and subject IDs. Repeated imports reuse valid cached analysis. Analysis alone never changes a timeline or approves an agent proposal.

Adding a new clip to a **portrait project** tries `balanced_tight`, then `balanced_tracking` if static framing cannot follow motion, automatically when the complete selected interval has one usable subject and supported timing. This is part of the user's ordinary import command/proposal. Existing clips are untouched. Otherwise the clip retains its import crop and carries `metadata.portraitAutoFraming.status: needs_input` with the reason. An unavailable analyzer does not prevent a normal import, but is explicitly reported in the media's `portraitAnalysis` field. Long footage takes longer because every decoded frame is measured.

Use `node bin/eme-portrait.js analyze --input footage.mp4 --output analysis.json` for standalone analysis. For an existing project, `node bin/eme-portrait.js execute --project before.json --operation edit.json --output result.json` analyzes the referenced footage and executes the ordinary operation atomically. Output files are not overwritten. The exported `PortraitAnalysisService` offers the same async `analyze(path)` and `execute(project, operation)` methods for core integrations. The synchronous `OperationExecutor` continues to consume already-attached evidence.

`EME_PORTRAIT_RUNTIME`, or `EME_PORTRAIT_PYTHON` and `EME_PORTRAIT_MODEL`, can select a different installation. The tested installation is Python 3.12 on macOS CPU; other environments still need their own installation verification.

```json
{"type":"reframe_portrait","params":{"clipId":"selected-video","decision":"edit","subjectId":"auto","sourceRange":{"unit":"seconds","start":"3","end":"7"},"framing":"balanced_tight","zoom":1,"fitProjectDuration":false}}
```

All seven params are required. `subjectId: auto` resolves only to the single continuous person identified by analysis; it fails when selection is ambiguous. An explicit ID must match the observations (for example `person-1`). It is a track identifier, not facial identity recognition. Source range supports seconds (decimal strings), frames (integer start and exclusive end), tail_frames (integer count), original_frames for normalized footage, or keep. Source fps controls source-frame arithmetic; project fps controls sampling. Ordinary CFR boundaries must be exact. Normalized phone footage uses the first editing-copy frame at or after each requested elapsed-time boundary; that quantization is explicitly recorded and is less than 1/30 second. Native integer downsampling preserves exact source indices, including ordinary clips without portrait metadata.

Framing `balanced_tight` centers observed outer shoulders and allows balanced clipping, following the human-approved D2 reference. `keep` retains the existing crop for timing-only edits. `preserve` and `needs_input` decisions require framing keep, sourceRange keep, zoom 1, fitProjectDuration false; they leave the project and revision unchanged.

The selected asset carries `metadata.portraitEvidence`, with sourceSha256, coordinateSpace `source_pixels`, variableFrameRate false, width, height, fps {num,den}, frameCount, and subjects keyed by subject ID. Each subject's dense observation records contain frame, left, right, headTop, shoulderY and confidence. The analyzer estimates outer shoulders using pose joints and a segmentation mask, rather than centering only the face. It measures image motion to bridge at most three missing body-detection frames, requiring at least 12 consistent tracked features, forward/backward agreement, bounded motion and a fresh matching face. These rows are labelled `measurementMethod: forward_backward_optical_flow`; longer or unverified gaps stay missing. A checksum binds observations to footage, but does not establish detector accuracy. Model-generated landmarks are not accepted as operation parameters. Agent context summarizes IDs and exact coverage ranges; complete observations stay in the canonical project, and the context snapshot digest refers to that complete project.

The operation preserves unrelated layers. It follows explicit `clip.metadata.linkedAudioClipIds`, or Studio's `audio-<videoId>` convention, only when the linked audio's timing matches. Locked/protected clips, unmatched links, existing transforms/animations, incomplete body evidence, or excessive torso motion require review. `fitProjectDuration` is permitted only for the selected video and linked audio, without other layers.

Use OperationExecutor.execute(project, operation) or submit through Studio's normal proposal path. Studio approval semantics remain unchanged. A no-op is not a successful requested edit merely because execution succeeded: model evaluation separately checks the requested decision and resulting project.

For low-resolution source-level previews, `deliveryProfile.audioMode: "preserve_level"` disables mandatory loudness normalization while retaining existing peak attenuation. This is explicit in the canonical project; default delivery mastering is unchanged.

## Validated scope and remaining limits

The v20 report and native before/after renders are under `research/eme-body-v20` in the parent workspace. Fifteen fixed engineering cases cover three new 12-second interview recordings, source-second/frame/tail selections, 30-to-15 fps sampling, crop preservation and two real negative controls. Every decoded source frame was analyzed. These short NASA interviews do not establish broad demographic, camera or motion coverage; detector agreement with its own geometry checks is not independent ground-truth anatomy. Visual contact-sheet review supplements the render tests.

Core now prepares display-rotated and variable-frame-rate footage automatically. An upright, lossless 30 fps editing copy and aligned audio are cached separately from the original. The receipt binds every output frame to an original decoded frame and retains original PTS, rotation, dimensions, hash and source clock policy. CFR timestamp quantization uses its verified nominal cadence to avoid artificial repeats. VFR uses original elapsed timestamps and hold-last-frame sampling; frames can repeat/drop but speech speed is unchanged. `frames` and `tail_frames` name editing-copy frames; `original_frames` explicitly indexes original decoded frames. HDR/10-bit phone footage, unusual rotation, invalid timestamps, and files over ten minutes require a separate ingest/color workflow. Do not describe these as fully supported phone footage.

`balanced_tracking` follows measured shoulder motion with a fixed-size smooth crop. `eye_line_tracking` also uses measured eye centers vertically, targeting 35% of frame height where source bounds, headroom and shoulder visibility permit it. Horizontal framing remains torso balanced. It never changes eye pixels. Both modes produce source-hash-bound, per-frame crop paths executed by the native renderer; ordinary `keep` preserves a valid existing path and requires complete coverage. Rotating an already-cropped raw source, or normalizing an existing moving path, requires explicit reframing rather than silently reinterpreting coordinates. Normalizing a video does not replace a separately supplied dialogue/voiceover asset.

The pipeline still supports exact integer source/output rate conversion, not arbitrary retiming. Small faces, occlusion, multi-panel reels, cuts and missing anatomy can prevent automatic edits. An automatic rejection is an uncompleted edit, not a quality win. Baked-in captions are not detected or automatically protected by this crop operation.

## Optional gaze-redirection preview

Run `python3.12 scripts/setup-gaze.py` to install a separate CPU TensorFlow environment and checksum-pinned pretrained gaze weights. This runs inference only. Then:

```sh
node bin/eme-portrait.js gaze-preview --enable --input footage.mp4 --output eye-preview.mkv --vertical -5 --horizontal 0 --report eye-preview.json
```

The core `previewGaze` API in `src/portrait/gaze.js` exposes the same behavior. Both angles must be supplied, each between -10 and +10 degrees. Output is a new lossless MKV, never an overwritten source or automatic timeline edit. The preview uses source-bound face measurements, avoids detected blinks and strong head poses, fades around uncertain intervals and blends only within the eye patches. The receipt lists changed/skipped frames. Zero-angle previews are pixel-preserving. `EME_GAZE_RUNTIME` selects an alternate environment.

This is **experimental angular redirection, not validated automatic camera eye contact**. Arbitrary recordings do not provide the camera/reading-target calibration needed to certify where the speaker should look. Landmark blink/pose gates are estimates; human visual review is still required. The downloaded pretrained model is attributed in `src/portrait/gaze-model.json` and `gaze-LICENSE.txt`; no model weights are trained here. Small eyes, glasses, fast turns and cropped faces remain difficult.

## v21 engineering evidence

See the separate `research/eme-phone-v21/review.html` in the parent workspace for downloaded Muse references, source provenance, real preview videos, initial failures and revisions. Controlled rotated/VFR derivatives of reel excerpts are explicitly labelled; they are not native phone originals. Published reels may already contain corrections, overlays and cuts. They are engineering references, not clean training pairs.

The earlier frozen benchmark, editing-model weights and v17–v20 artifacts are preserved. No training, Colab usage or new editing-LLM benchmark inference was performed for v21. Local pose/face and pretrained gaze inference were used. This iteration measures core execution and perception behavior; it does not establish that a fine-tuned language model improved.

## Executable model tool plans

`eme-tool-plan` accepts `eme.tool-plan.v1` JSON and executes the selected operations atomically. `context --project project.json` emits compact measured context; `execute --project project.json --plan plan.json --out result.json` writes a separate result and never overwrites the input. The API is `executeToolPlan(project, plan)` from `src/creative/tool-plan.js`.

Supported operations are `reframe_portrait`, `caption_from_evidence`, `sequence_from_sources`, `delete_clip` for editable overlays, and `modify_clip` for titles. A plan binds the project ID and revision. `preserve`, `needs_input` and `requires_tool` decisions carry no operations. The executor does not parse the user's brief, repair JSON, or select an expected answer.

Source transcripts must be bound to the asset hash and carry integer source-time cue boundaries. Captions copy those words and map complete phrases through source trims to output frames. Machine/source subtitles remain draft phrase alignment; this does not provide word-level karaoke. Linked captions are reprojected when timing changes; partial phrases require replanning. Protected captions and clips remain protected through both native operations and the plan API.

Caption styles live in `project.metadata.captionStyles`. For automatic face avoidance, include `avoidFace: true`, `safeTop`, `safeBottom`, `fontSize`, `color`, and preferred center offset `y`. Face outlines come from the detected face landmarks, independently of the stricter eye-resolution threshold used for eye tracking. The placement compiler keeps the whole caption below or above the observed face across its visible interval, within the configured safe area. When face outlines are unavailable it uses the conservative head/shoulder envelope, and refuses a placement with no safe space. Safe bounds are project settings, not a guarantee about every platform's UI.

The model chooses source ranges, subjects, cue IDs and tools. EME computes crop paths, frame arithmetic and caption coordinates. Current local training experiments use text descriptions of this evidence; they do not train a model on video pixels. Automatic camera-contact synthesis remains outside this validated interface.
