"""Bounded-memory SAM2 propagation for long local validation clips.
Resegments the shared boundary image using the previous measured mask bounds.
A manual first-frame object box is required; identity still needs visual review.
"""
from pathlib import Path
import json,gc,cv2,numpy as np,torch
from sam2.build_sam import build_sam2_video_predictor
from video_mask_track import sha

def measure(source,output,checkpoint,box,track_id,device='mps',chunk_frames=48):
 output=Path(output);output.mkdir(parents=True,exist_ok=False);(output/'masks').mkdir()
 cap=cv2.VideoCapture(str(source));fps=cap.get(5);w=int(cap.get(3));h=int(cap.get(4));n=int(cap.get(7));rows=[];carry=None;offset=0
 predictor=build_sam2_video_predictor('configs/sam2.1/sam2.1_hiera_t.yaml',str(checkpoint),device=device,apply_postprocessing=False)
 with torch.inference_mode():
  while offset<n:
   frames=output/f'chunk-{offset:06}';frames.mkdir();cap.set(1,offset);count=min(chunk_frames,n-offset)
   for j in range(count):
    ok,b=cap.read()
    if not ok:raise ValueError('Source decode failed')
    cv2.imwrite(str(frames/f'{j:06}.jpg'),b,[cv2.IMWRITE_JPEG_QUALITY,97])
   state=predictor.init_state(video_path=str(frames),offload_video_to_cpu=True,offload_state_to_cpu=True)
   if carry is None and offset==0:
    x,y,bw,bh=box;predictor.add_new_points_or_box(state,frame_idx=0,obj_id=1,box=np.array([x,y,x+bw,y+bh],np.float32))
   elif carry is not None:
    ys,xs=np.where(carry>0)
    # Reobserve the SAME overlapping frame. Direct mask conditioning corrupted
    # subsequent MPS propagation in the long-video check; use an image box prompt.
    predictor.add_new_points_or_box(state,frame_idx=0,obj_id=1,box=np.array([xs.min(),ys.min(),xs.max()+1,ys.max()+1],np.float32))
   else:raise ValueError('Object lost at chunk boundary; recovery required, no stale box used')
   for j,ids,logits in predictor.propagate_in_video(state):
    i=offset+j;mask=(logits[0,0]>0).cpu().numpy().astype('uint8')*255;ys,xs=np.where(mask>0)
    r=dict(frame=i,observed=False,bbox=None,reason='no_object_mask')
    if len(xs)>=16:
     p=output/'masks'/f'{i:06}.png';cv2.imwrite(str(p),mask);r.update(observed=True,bbox=[int(xs.min()),int(ys.min()),int(xs.max()-xs.min()+1),int(ys.max()-ys.min()+1)],mask_path=str(p.resolve()),mask_sha256=sha(p),reason=None)
    if i<len(rows):rows[i]=r
    else:rows.append(r)
    carry=mask if r['observed'] else None
   del state;gc.collect()
   for p in frames.iterdir():p.unlink()
   frames.rmdir()
   if device=='mps':torch.mps.empty_cache()
   print('completed',track_id,offset+count,'/',n,flush=True)
   if offset+count>=n:break
   offset+=count-1
 cap.release();del predictor;gc.collect()
 if device=='mps':torch.mps.empty_cache()
 doc=dict(schema_version='eme.object-track.v1',id=track_id,source_sha256=sha(source),width=w,height=h,frames=n,fps=fps,reference_frame=0,reference_bbox=box,checkpoint_sha256=sha(checkpoint),method='SAM2.1 tiny; manually initialized; 48-frame overlapping chunks; boundary frame resegmented from measured mask bounds; visual identity review required',records=rows)
 (output/'track.json').write_text(json.dumps(doc,indent=2));return doc
