"""SAM2 masks with automatically proposed recovery observations.
No box extrapolation is labelled as an observation. Recovery requires image evidence.
"""
from pathlib import Path
import json,cv2,numpy as np,torch,gc
from sam2.build_sam import build_sam2_video_predictor
from video_mask_track import measure,sha
from object_recovery import propose

def refine(source,baseline,output,checkpoint,device='cuda'):
 output=Path(output);output.mkdir(parents=True,exist_ok=False);(output/'masks').mkdir()
 proposals=propose(source,baseline);(output/'recovery-proposals.json').write_text(json.dumps(proposals,indent=2))
 seeds=proposals['seeds'][:6]
 if not seeds:
  baseline=dict(baseline,recovery_seeds=[],recovery_attempted=True);(output/'track.json').write_text(json.dumps(baseline,indent=2));return baseline
 frames=Path(baseline['records'][baseline['reference_frame']]['mask_path']).parent.parent/'frames'
 if not frames.exists():
  frames=output/'frames';frames.mkdir();cap=cv2.VideoCapture(str(source));i=0
  while True:
   ok,b=cap.read()
   if not ok:break
   cv2.imwrite(str(frames/f'{i:06}.jpg'),b,[cv2.IMWRITE_JPEG_QUALITY,97]);i+=1
  cap.release()
 predictor=build_sam2_video_predictor('configs/sam2.1/sam2.1_hiera_t.yaml',str(checkpoint),device=device,apply_postprocessing=False)
 rows=[dict(frame=i,observed=False,bbox=None,reason='no_object_mask') for i in range(baseline['frames'])]
 with torch.inference_mode():
  state=predictor.init_state(video_path=str(frames),offload_video_to_cpu=True,offload_state_to_cpu=True)
  prompts=[dict(frame=baseline['reference_frame'],bbox=baseline['reference_bbox'])]+seeds
  for p in prompts:
   x,y,w,h=p['bbox'];predictor.add_new_points_or_box(inference_state=state,frame_idx=p['frame'],obj_id=1,box=np.array([x,y,x+w,y+h],np.float32))
  start=min(p['frame'] for p in prompts)
  for reverse in [False,True]:
   for i,ids,logits in predictor.propagate_in_video(state,start_frame_idx=start,reverse=reverse):
    mask=(logits[0,0]>0).cpu().numpy().astype('uint8')*255;ys,xs=np.where(mask>0)
    if len(xs)>=16:
     p=output/'masks'/f'{i:06}.png';cv2.imwrite(str(p),mask)
     rows[i]=dict(frame=i,observed=True,bbox=[int(xs.min()),int(ys.min()),int(xs.max()-xs.min()+1),int(ys.max()-ys.min()+1)],mask_path=str(p.resolve()),mask_sha256=sha(p),reason=None)
  del state,predictor;gc.collect();torch.cuda.empty_cache() if device=='cuda' else None
 (output/'resegmented-records.json').write_text(json.dumps(rows,indent=2))
 # Recovery augments gaps; it must not delete an existing measured observation.
 rows=[dict(old,recovery_added=False) if old['observed'] else dict(new,recovery_added=new['observed']) for old,new in zip(baseline['records'],rows)]
 result=dict(baseline,records=rows,recovery_seeds=seeds,recovery_attempted=True,method=baseline['method']+'; automatic colour/shape/temporal recovery prompts and SAM2 resegmentation')
 (output/'track.json').write_text(json.dumps(result,indent=2));return result

def measure_recovering(source,output,checkpoint,box,reference_frame,track_id,device='cuda'):
 root=Path(output);root.mkdir(parents=True,exist_ok=False)
 baseline=measure(source,root/'baseline',checkpoint,box,reference_frame,track_id,device)
 result=refine(source,baseline,root/'recovered',checkpoint,device)
 (root/'track.json').write_text(json.dumps(result,indent=2));return result
