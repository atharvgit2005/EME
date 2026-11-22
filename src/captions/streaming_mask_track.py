"""Continuous SAM2 tracking with lazy video loading on memory-limited machines.
Uses the upstream frame preprocessing exactly; temporal state is never restarted.
The user-selected first-frame box identifies the object, not a generated caption.
"""
from pathlib import Path
import cv2,numpy as np,torch,json,gc
from collections import OrderedDict
from sam2.build_sam import build_sam2_video_predictor
from sam2.utils.misc import _load_img_as_tensor
from video_mask_track import sha
class LazyFrames:
 def __init__(self,paths,size):
  self.paths=paths;self.size=size;self.cache=OrderedDict();self.mean=torch.tensor([.485,.456,.406])[:,None,None];self.std=torch.tensor([.229,.224,.225])[:,None,None]
 def __len__(self):return len(self.paths)
 def __getitem__(self,i):
  if i not in self.cache:
   im,_,_=_load_img_as_tensor(str(self.paths[i]),self.size);self.cache[i]=((im.float()-self.mean)/self.std).contiguous()
   if len(self.cache)>2:self.cache.popitem(last=False)
  return self.cache[i]

def measure(source,output,checkpoint,box,track_id,device='mps'):
 output=Path(output);output.mkdir(parents=True,exist_ok=False);frames=output/'frames';frames.mkdir();(output/'masks').mkdir();boot=output/'bootstrap';boot.mkdir()
 cap=cv2.VideoCapture(str(source));fps=cap.get(5);w=int(cap.get(3));h=int(cap.get(4));n=0
 while True:
  ok,b=cap.read()
  if not ok:break
  cv2.imwrite(str(frames/f'{n:06}.jpg'),b,[cv2.IMWRITE_JPEG_QUALITY,97]);n+=1
 cap.release();(boot/'000000.jpg').write_bytes((frames/'000000.jpg').read_bytes())
 predictor=build_sam2_video_predictor('configs/sam2.1/sam2.1_hiera_t.yaml',str(checkpoint),device=device,apply_postprocessing=False);rows=[]
 with torch.inference_mode():
  state=predictor.init_state(video_path=str(boot),offload_video_to_cpu=True,offload_state_to_cpu=True)
  state['images']=LazyFrames([frames/f'{i:06}.jpg' for i in range(n)],predictor.image_size);state['num_frames']=n
  x,y,bw,bh=box;predictor.add_new_points_or_box(state,frame_idx=0,obj_id=1,box=np.array([x,y,x+bw,y+bh],np.float32))
  for i,ids,logits in predictor.propagate_in_video(state):
   mask=(logits[0,0]>0).cpu().numpy().astype('uint8')*255;ys,xs=np.where(mask>0);r=dict(frame=i,observed=False,bbox=None,reason='no_object_mask')
   if len(xs)>=16:
    p=output/'masks'/f'{i:06}.png';cv2.imwrite(str(p),mask);r.update(observed=True,bbox=[int(xs.min()),int(ys.min()),int(xs.max()-xs.min()+1),int(ys.max()-ys.min()+1)],mask_path=str(p.resolve()),mask_sha256=sha(p),reason=None)
   rows.append(r)
   # Only pixels are loaded lazily. SAM2's temporal memory is retained unchanged.
   if i%40==0:print(track_id,i,'/',n,flush=True)
  del state,predictor;gc.collect()
  if device=='mps':torch.mps.empty_cache()
 doc=dict(schema_version='eme.object-track.v1',id=track_id,source_sha256=sha(source),width=w,height=h,frames=n,fps=fps,reference_frame=0,reference_bbox=box,checkpoint_sha256=sha(checkpoint),method='SAM2.1 tiny; manually initialized; continuous temporal memory with two-frame lazy pixel cache; visual review required',records=rows)
 (output/'track.json').write_text(json.dumps(doc,indent=2));return doc
