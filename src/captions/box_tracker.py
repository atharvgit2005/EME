"""CPU CSRT tracking for labels that do not need foreground masks.
Tracks image evidence on every frame. A failed update is absent, never a held box.
Selected target is initialized explicitly; similar-object identity needs review.
"""
from pathlib import Path
import cv2,json,hashlib

def measure(source,output,box,track_id):
 output=Path(output);output.mkdir(parents=True,exist_ok=False);cap=cv2.VideoCapture(str(source));fps=cap.get(5);w=int(cap.get(3));h=int(cap.get(4));n=int(cap.get(7));ok,b=cap.read()
 if not ok:raise ValueError('Source decode failed')
 tracker=cv2.TrackerCSRT_create();tracker.init(b,tuple(box));rows=[dict(frame=0,observed=True,bbox=list(box),reason=None)]
 for i in range(1,n):
  ok,b=cap.read()
  if not ok:raise ValueError('Source decode failed')
  found,bb=tracker.update(b);x,y,bw,bh=map(int,bb)
  valid=bool(found and bw>2 and bh>2 and x<w and y<h and x+bw>0 and y+bh>0)
  bounds=[max(0,x),max(0,y),min(w,x+bw)-max(0,x),min(h,y+bh)-max(0,y)] if valid else None
  rows.append(dict(frame=i,observed=valid,bbox=bounds,reason=None if valid else 'tracker_no_match'))
 cap.release();doc=dict(schema_version='eme.object-track.v1',id=track_id,source_sha256=hashlib.sha256(Path(source).read_bytes()).hexdigest(),width=w,height=h,frames=n,fps=fps,reference_frame=0,reference_bbox=box,mask_available=False,method='OpenCV CSRT; image-based bbox per frame; manually selected reference; no segmentation masks; visual identity review required',records=rows)
 (output/'track.json').write_text(json.dumps(doc,indent=2));return doc
