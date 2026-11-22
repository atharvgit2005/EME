"""Fill isolated pose gaps only when bidirectional image motion agrees.
No interpolated box, stale coordinate hold, or recovery across cuts.
"""
import cv2,numpy as np,json,hashlib
from pathlib import Path

def warp_observation(a,b,mask):
 ga=cv2.cvtColor(a,cv2.COLOR_BGR2GRAY);gb=cv2.cvtColor(b,cv2.COLOR_BGR2GRAY)
 pts=cv2.goodFeaturesToTrack(ga,maxCorners=120,qualityLevel=.01,minDistance=4,mask=mask)
 if pts is None or len(pts)<12:return None
 nxt,ok,_=cv2.calcOpticalFlowPyrLK(ga,gb,pts,None,winSize=(21,21),maxLevel=3)
 back,rok,_=cv2.calcOpticalFlowPyrLK(gb,ga,nxt,None,winSize=(21,21),maxLevel=3)
 good=(ok[:,0]>0)&(rok[:,0]>0)&(np.linalg.norm(back[:,0]-pts[:,0],axis=1)<1)
 if good.sum()<12:return None
 affine,inliers=cv2.estimateAffinePartial2D(pts[good],nxt[good],method=cv2.RANSAC,ransacReprojThreshold=2)
 if affine is None or inliers.mean()<.7:return None
 scale=float(np.linalg.norm(affine[0,:2]))
 if not .85<=scale<=1.18:return None
 return cv2.warpAffine(mask,affine,(b.shape[1],b.shape[0]),flags=cv2.INTER_NEAREST)

def recover(source,track,output):
 output=Path(output);output.mkdir(parents=True,exist_ok=False);cap=cv2.VideoCapture(str(source));frames=[]
 while True:
  ok,b=cap.read()
  if not ok:break
  frames.append(b)
 cap.release()
 if hashlib.sha256(Path(source).read_bytes()).hexdigest()!=track['source_sha256'] or len(frames)!=track['frames']:raise ValueError('Track/source mismatch')
 rows=[dict(r) for r in track['records']];recovered=[]
 for i in range(1,len(rows)-1):
  if rows[i]['observed'] or not track['records'][i-1]['observed'] or not track['records'][i+1]['observed']:continue
  left=cv2.imread(track['records'][i-1]['mask_path'],0);right=cv2.imread(track['records'][i+1]['mask_path'],0)
  a=warp_observation(frames[i-1],frames[i],left);b=warp_observation(frames[i+1],frames[i],right)
  if a is None or b is None:continue
  intersection=(a>0)&(b>0);union=(a>0)|(b>0);iou=float(intersection.sum())/max(1,int(union.sum()))
  if iou<.75:continue
  mask=intersection.astype('uint8')*255;ys,xs=np.where(mask>0);p=output/f'{i:06}.png';cv2.imwrite(str(p),mask)
  rows[i].update(observed=True,bbox=[int(xs.min()),int(ys.min()),int(xs.max()-xs.min()+1),int(ys.max()-ys.min()+1)],mask_path=str(p.resolve()),mask_sha256=hashlib.sha256(p.read_bytes()).hexdigest(),reason=None,recovery_method='bidirectional measured optical flow',agreement_iou=iou);recovered.append(dict(frame=i,iou=iou))
 result=dict(track,records=rows,isolated_gap_recovery=recovered);(output/'track.json').write_text(json.dumps(result,indent=2));return result
