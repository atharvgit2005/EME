#!/usr/bin/env python3
"""Execute a model-produced cinematic caption plan; never invent a replacement."""
from pathlib import Path
import argparse,json,sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/captions'))
from cinematic import render
p=argparse.ArgumentParser(description=__doc__)
for name in ['source','context','plan','fonts','output']:p.add_argument('--'+name,required=True)
p.add_argument('--track')
a=p.parse_args()
track=json.loads(Path(a.track).read_text()) if a.track else {}
result=render(a.source,track,json.loads(Path(a.plan).read_text()),json.loads(Path(a.context).read_text()),a.output,a.fonts)
print(json.dumps(result,indent=2))
