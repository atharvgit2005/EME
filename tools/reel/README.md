# Reference reel authoring prototype

This local workflow adapts a reference's pacing and visual language to a supplied
talking-head take. It is currently an explicit 1080×1920, 30 fps art direction,
not a general automatic reference-matching model or a new Studio feature.

```sh
python3 -m venv /path/to/edit/.venv
/path/to/edit/.venv/bin/pip install -r tools/reel/requirements.txt
node tools/recreate-reference-reel.cjs /path/to/edit/edit-spec.json
```

Use `--prepare-only` to validate and write the canonical project and operation log.
Use `--qa-only` to inspect an existing final render. `EME_REEL_PYTHON` overrides the
Python executable. FFmpeg/ffprobe and the named macOS system fonts are required.

The spec contains source-frame intervals, an explicit source crop, and source-time
caption cues. The Node entry point constructs all initial timeline clips through
`OperationExecutor`, checks the project through `ProjectManager`, and maps caption
timings across removed pauses. The original file remains unchanged.

EME's `AudioMixerEngine` performs the actual source trims, short boundary fades,
sample-accurate mix, and loudness mastering. Dialogue cleanup and synthetic swoosh
assets are explicit preprocessing steps. The Python renderer reads canonical clip
timing and text metadata to compose the shot changes, collage, nonlinear title
entrances and graphic accents. Its HLG conversion assumes a 1000-nit HLG display
and 203-nit SDR white, followed by the recorded creative grade.

The final H.264/AAC MP4 is checked with EME's `auditFinalMedia`: full decode,
dimensions/fps/duration, 48 kHz stereo, loudness, true peak, clipping and sync.
`qa.json` is technical media QA, not proof of editorial similarity or approval.
This offline renderer does not claim the verified-native renderer supports its
collage/grade/motion metadata, and does not modify or bypass Studio proposal
approval state. The project is reproducible with this tool; importing it into
Studio does not reproduce those extra effects automatically.

Outputs include `project.eme.json`, `render-project.eme.json`, `operations.json`,
`edit-decisions.json`, `audio-qa.json`, `qa.json`, frame samples and the final MP4.
Generated media and downloaded references belong outside the source repository.
