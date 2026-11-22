#!/usr/bin/env python3
"""Execute a model-produced relational caption plan without rewriting it."""
from pathlib import Path
import argparse,json,sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/captions'))
from relational import render
from caption_contract import parse
p=argparse.ArgumentParser(description=__doc__)
for name in ['source','context','plan','fonts','output']:p.add_argument('--'+name,required=True)
p.add_argument('--track');a=p.parse_args()
track=json.loads(Path(a.track).read_text()) if a.track else {}
plan=parse(Path(a.plan).read_text())
if plan.get('schema_version')=='eme.cinematic.v3':
 from fitted_caption import render
print(json.dumps(render(a.source,track,plan,json.loads(Path(a.context).read_text()),a.output,a.fonts),indent=2))
