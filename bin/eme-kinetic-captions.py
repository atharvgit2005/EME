#!/usr/bin/env python3
"""Execute a source-bound eme.caption-plan.v2 without altering the source project."""
from pathlib import Path
import argparse,json,sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/captions'))
from kinetic import render
p=argparse.ArgumentParser();p.add_argument('--project',required=True);p.add_argument('--plan',required=True);p.add_argument('--output',required=True);p.add_argument('--fonts',required=True);a=p.parse_args()
print(json.dumps(render(json.loads(Path(a.project).read_text()),json.loads(Path(a.plan).read_text()),a.output,a.fonts),indent=2))
