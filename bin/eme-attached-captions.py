#!/usr/bin/env python3
"""Render v3 editable captions or measure a selected planar surface."""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'src/captions'))
from attached import apply_plan, render
from surface_track import track, track_flow

parser = argparse.ArgumentParser(description=__doc__)
commands = parser.add_subparsers(dest='command', required=True)
t = commands.add_parser('track')
t.add_argument('--source', required=True)
t.add_argument('--quad', required=True, help='JSON reference quadrilateral, pixels, TL TR BR BL')
t.add_argument('--reference-frame', type=int, required=True)
t.add_argument('--id', required=True)
t.add_argument('--output', required=True)
t.add_argument('--method', choices=['features','flow'], default='features')
for name in ['validate', 'render']:
    p = commands.add_parser(name)
    p.add_argument('--project', required=True)
    p.add_argument('--plan', required=True)
    if name == 'render':
        p.add_argument('--output', required=True)
        p.add_argument('--fonts', required=True)
args = parser.parse_args()
if args.command == 'track':
    out = Path(args.output)
    if out.exists(): raise SystemExit('Output already exists')
    measure = track_flow if args.method == 'flow' else track
    doc = measure(args.source, json.loads(args.quad), args.reference_frame, args.id)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(doc, indent=2))
    print(json.dumps({'frames': doc['frames'], 'observed': sum(r['observed'] for r in doc['records'])}))
else:
    project = json.loads(Path(args.project).read_text())
    plan = json.loads(Path(args.plan).read_text())
    if args.command == 'validate':
        apply_plan(project, plan)
        print(json.dumps({'contract_valid': True, 'render_and_tracking_not_checked': True}))
    else:
        print(json.dumps(render(project, plan, args.output, args.fonts), indent=2))
