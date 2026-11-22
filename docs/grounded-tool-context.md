# Grounded tool context

`src/creative/tool-grounding.js` provides a read-only planning view of canonical EME projects. It retains the existing `eme.tool-plan.v1` output contract and executor.

- `groundedToolContext(project)` includes full asset duration, decoded source bounds, current selection facts, measured subject/eye coverage, caption cue coverage, and explicit capability distinctions.
- `inspectRange(project, {clipId, sourceRange, subjectId})` resolves an explicit proposed source range and returns its frame bounds, output frame count, body/eye coverage, and complete/partial caption cues. It does not change the project or decide which edit to make.

The three clocks are separate: full source footage, the clip's selected source interval, and output timeline placement. `tail_frames` counts backwards from the full source end using decoded source fps. Caption projections for the current selection must be recomputed after a trim.

```sh
node bin/eme-grounding.js context --project /absolute/path/project.json
node bin/eme-grounding.js inspect --project /absolute/path/project.json --clip speaker --range '{"unit":"tail_frames","count":60}'
```

Projects need source-bound `portraitEvidence` with a valid decoded frame clock. Missing body observations need not prevent an otherwise valid timing-only edit that keeps the existing crop. Missing or stale source timing evidence cannot be assumed valid.

Eye-line tracking moves the crop using measured eye positions. It does not synthesize eye contact or change the speaker's gaze. Word-level karaoke and restoration of baked-in pixels also require tools outside this contract.

This module and CLI are additive; they are not automatically wired into every Studio/chat planning entry point. The v23 diagnostic uses the new context explicitly. The existing executable plan validator remains responsible for schema, permissions, timing and evidence checks.

Native renderer 3.3 also preserves integer tick timing when positioning overlays. The regression test in `tests/canonical-caption-boundaries.test.js` verifies adjacent caption boundaries and one-frame cues against decoded output pixels.
