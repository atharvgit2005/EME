# Cinematic caption tool

`src/captions/engine.py` is a dedicated core caption compositor. It takes a normalized constant-frame-rate video plate, an authoritative frame-indexed cue sheet and an `eme.caption-plan.v1` styling plan. It preserves source audio, frame count and picture framing. It is exposed through `bin/eme-captions.py`; it is not yet registered as a Studio or canonical timeline operation.

Supported treatments:

- Cinematic/editorial foreground typography with full-phrase static, fade or restrained rise motion, optional word-index emphasis and a soft charcoal readability scrim.
- Actual extruded Blender text geometry, perspective and studio lighting, saved as editable `.blend` files and transparent cached plates. Plate translation is not a solved camera move.
- Decorative text behind a person using source-hashed, per-frame soft segmentation masks. Missing masks, unsupported speech occlusion and overly hidden titles fail explicitly. Estimated mattes need visual review, especially around hair and cuts.

The model references existing cue IDs. It cannot supply invented caption text, change timing, delete layers, restyle protected cues or silently substitute unsupported effects. Complete style fields are required. The caller must provide source copy and source-linked phrase intervals; word-level karaoke is not implemented. Production-resolution presets and scene-attached text tracking need further work.

## Run

Use a Python environment containing Pillow, NumPy and OpenCV. The existing EME portrait environment supplies them:

```sh
.eme/portrait-runtime/bin/python bin/eme-captions.py PROJECT.json PLAN.json OUTPUT_DIRECTORY RESOURCES.json
```

`RESOURCES.json` contains `fonts` (directory containing the configured font files), `blender` (executable path), and `cache` (directory for editable Blender plates). Font aliases currently resolve to InstrumentSerif-Regular, ArchivoBlack-Regular and Anton-Regular. Font assets are not bundled by this change. Sizes are authored in output pixels; this pilot uses 270 × 480 footage.

Outputs include `render.mp4`, the editable source project and plan, text plates, per-frame placement/visibility records and technical validation. The renderer checks source and matte hashes, cue intervals, output frame count, successful complete decoding and preserved compressed audio packets. Training/evaluation scripts additionally check every output timestamp and exact cue activation. These checks do not measure artistic mastery.

The optional person-matte worker uses MediaPipe's pose segmentation on every source frame. It performs no inferred replacement across missing detections. A new shot without complete matte evidence requires another capability or foreground typography.

## Focused model experiment

The caption-v24 pilot trains a separate LoRA adapter on structured context and executable plans, not on video pixels. Its dataset contains 80 authored workflow variants across three recordings, including eight source-subtitle workflows. The 28 fresh cases use three separate recordings. This is a tool-compliance and constrained-design pilot, not a large independent cinematography corpus. The original private EME benchmark is excluded. Reference renders are examples, not evidence that model outputs are correct.

Do not overwrite the existing v22 adapter or automatically promote the caption adapter. Review the live-model renders and the frozen experiment report first.
