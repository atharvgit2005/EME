"""SAM 2.1 instance mask propagation; inference only, source-bound output.
The first object box is supplied by the caller. Masks are predictions and need
visual validation; this is not automatic object discovery or a proven identity.
"""
from pathlib import Path
import json,hashlib,gc
import cv2,numpy as np,torch
from sam2.build_sam import build_sam2_video_predictor

def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def measure(source,output,checkpoint,box,reference_frame,track_id,device='mps'):
 source=Path(source);output=Path(output);output.mkdir(parents=True,exist_ok=False);frames=output/'frames';frames.mkdir();masks=output/'masks';masks.mkdir()
 cap=cv2.VideoCapture(str(source));fps=cap.get(cv2.CAP_PROP_FPS);w=int(cap.get(3));h=int(cap.get(4));n=0
 while True:
  ok,b=cap.read()
  if not ok:break
  cv2.imwrite(str(frames/f'{n:06}.jpg'),b,[cv2.IMWRITE_JPEG_QUALITY,97]);n+=1
 cap.release();predictor=build_sam2_video_predictor('configs/sam2.1/sam2.1_hiera_t.yaml',str(checkpoint),device=device,apply_postprocessing=False)
 rows=[dict(frame=i,observed=False,bbox=None,reason='no_object_mask') for i in range(n)]
 with torch.inference_mode():
  state=predictor.init_state(video_path=str(frames),offload_video_to_cpu=True,offload_state_to_cpu=True)
  x,y,bw,bh=box
  predictor.add_new_points_or_box(inference_state=state,frame_idx=reference_frame,obj_id=1,box=np.array([x,y,x+bw,y+bh],np.float32))
  for reverse in [False,True]:
   for i,ids,logits in predictor.propagate_in_video(state,start_frame_idx=reference_frame,reverse=reverse):
    mask=(logits[0,0]>0).cpu().numpy().astype('uint8')*255;ys,xs=np.where(mask>0)
    if len(xs)>=16:
     p=masks/f'{i:06}.png';cv2.imwrite(str(p),mask)
     rows[i]=dict(frame=i,observed=True,bbox=[int(xs.min()),int(ys.min()),int(xs.max()-xs.min()+1),int(ys.max()-ys.min()+1)],mask_path=str(p.resolve()),mask_sha256=sha(p),reason=None)
    if i%30==0:print(track_id,i,'/',n,flush=True)
  del state,predictor;gc.collect()
  if device=='mps':torch.mps.empty_cache()
 doc=dict(schema_version='eme.object-track.v1',id=track_id,source_sha256=sha(source),width=w,height=h,frames=n,fps=fps,reference_frame=reference_frame,reference_bbox=box,checkpoint_sha256=sha(checkpoint),method='SAM 2.1 tiny video memory; box initialization; mask-derived bounds; visual review required',records=rows)
 (output/'track.json').write_text(json.dumps(doc,indent=2));return doc
