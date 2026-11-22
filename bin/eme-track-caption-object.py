#!/usr/bin/env python3
"""Track an explicitly selected object, with evidence-based recovery of lost views.
Inference only. SAM2 dependencies/config package must be available on PYTHONPATH.
"""
from pathlib import Path
import sys,argparse,json
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/captions'))
p=argparse.ArgumentParser(description=__doc__)
for n in ['source','output','checkpoint','track-id']:p.add_argument('--'+n,required=True)
p.add_argument('--box',required=True,nargs=4,type=int,metavar=('X','Y','WIDTH','HEIGHT'));p.add_argument('--reference-frame',type=int,default=0);p.add_argument('--device',choices=['cuda','mps','cpu'],default='mps')
a=p.parse_args()
from recovering_tracker import measure_recovering
result=measure_recovering(a.source,a.output,a.checkpoint,a.box,a.reference_frame,a.track_id,a.device)
print(json.dumps(dict(track=str(Path(a.output)/'track.json'),observed_frames=sum(r['observed'] for r in result['records']),recovery_seeds=result.get('recovery_seeds',[]),visual_review_required=True),indent=2))
