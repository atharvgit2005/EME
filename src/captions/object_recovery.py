"""Conservative appearance proposals for offline lost-object recovery.
Uses observed foreground/background colour statistics, shape and temporal agreement.
Proposals are NOT instance masks and do not establish identity among lookalikes.
"""
import cv2,numpy as np,json,hashlib
from pathlib import Path

def appearance(frame,mask):
 hsv=cv2.cvtColor(frame,cv2.COLOR_BGR2HSV)
 ring=cv2.dilate(mask,np.ones((13,13),np.uint8));ring[mask>0]=0
 fg=cv2.calcHist([hsv],[0,1],mask,[36,32],[0,180,0,256]);bg=cv2.calcHist([hsv],[0,1],ring,[36,32],[0,180,0,256])
 fg=cv2.GaussianBlur(fg,(3,3),.7);bg=cv2.GaussianBlur(bg,(3,3),.7)
 fg/=max(float(fg.sum()),1);bg/=max(float(bg.sum()),1)
 support=(fg>.035*fg.max());ratio=fg/(fg+bg+.00001)
 lookup=(support*(ratio>.65)).astype(np.uint8)*255
 ys,xs=np.where(mask>0);box=[int(xs.min()),int(ys.min()),int(xs.max()-xs.min()+1),int(ys.max()-ys.min()+1)]
 return dict(lookup=lookup,hist=fg,box=box,saturation_floor=max(0,float(np.percentile(hsv[:,:,1][mask>0],10))-12))

def candidates(frame,model):
 hsv=cv2.cvtColor(frame,cv2.COLOR_BGR2HSV);h=np.minimum(35,hsv[:,:,0].astype(int)*36//180);s=np.minimum(31,hsv[:,:,1].astype(int)*32//256)
 mask=model['lookup'][h,s].copy();mask[hsv[:,:,1]<model['saturation_floor']]=0
 mask=cv2.morphologyEx(mask,cv2.MORPH_CLOSE,np.ones((3,3),np.uint8))
 count,labels,stats,_=cv2.connectedComponentsWithStats(mask)
 rw,rh=model['box'][2:];refarea=rw*rh;out=[]
 for j in range(1,count):
  x,y,w,h,area=map(int,stats[j]);aspect=w/max(1,h)/(rw/rh)
  if area<max(12,refarea*.09) or w*h>refarea*4 or min(w,h)<4 or not .45<aspect<2.2 or area/(w*h)<.3:continue
  m=(labels[y:y+h,x:x+w]==j).astype(np.uint8)*255
  hist=cv2.calcHist([hsv[y:y+h,x:x+w]],[0,1],m,[36,32],[0,180,0,256]);hist=cv2.GaussianBlur(hist,(3,3),.7);hist/=max(float(hist.sum()),1)
  similarity=1-float(cv2.compareHist(model['hist'],hist,cv2.HISTCMP_BHATTACHARYYA))
  if similarity<.48:continue
  out.append(dict(bbox=[x,y,w,h],score=similarity))
 out.sort(key=lambda v:v['score'],reverse=True)
 if len(out)>1 and out[0]['score']-out[1]['score']<.08:return [],'ambiguous_appearance'
 return out[:1],None if out else 'no_matching_appearance'

def propose(source,track):
 if hashlib.sha256(Path(source).read_bytes()).hexdigest()!=track['source_sha256']:raise ValueError('Recovery source hash mismatch')
 cap=cv2.VideoCapture(str(source));frames=[]
 while True:
  ok,b=cap.read()
  if not ok:break
  frames.append(b)
 cap.release()
 if len(frames)!=track['frames'] or len(track['records'])!=len(frames):raise ValueError('Recovery frame count mismatch')
 ref=track['reference_frame'];reference=track['records'][ref];mask=cv2.imread(reference['mask_path'],0)
 if hashlib.sha256(Path(reference['mask_path']).read_bytes()).hexdigest()!=reference['mask_sha256']:raise ValueError('Recovery reference mask changed')
 if mask is None or mask.shape!=frames[ref].shape[:2]:raise ValueError('Reference mask unavailable or wrong size')
 model=appearance(frames[ref],mask);rows=[]
 for i,b in enumerate(frames):
  cs,reason=candidates(b,model)
  rows.append(dict(frame=i,bbox=cs[0]['bbox'] if cs else None,score=cs[0]['score'] if cs else None,reason=reason,confirmed=False))
 # Require three neighbouring observations with a consistent position and scale.
 for i in range(1,len(rows)-1):
  group=rows[i-1:i+2]
  if not all(x['bbox'] for x in group):continue
  boxes=[x['bbox'] for x in group];centres=np.array([[x+w/2,y+h/2] for x,y,w,h in boxes]);sizes=np.array([[w,h] for x,y,w,h in boxes])
  if np.max(np.linalg.norm(np.diff(centres,axis=0),axis=1))<max(8,float(sizes.max())*.7) and np.max(sizes,axis=0).max()/max(1,np.min(sizes,axis=0).min())<4:rows[i]['confirmed']=True
 # Select independently observed, previously lost intervals, not every video frame.
 seeds=[];last=-10000
 for r in rows:
  if r['confirmed'] and not track['records'][r['frame']]['observed'] and r['frame']-last>=round(track['fps']):
   x,y,w,h=r['bbox'];pad=max(2,round(min(w,h)*.12));seeds.append(dict(frame=r['frame'],bbox=[max(0,x-pad),max(0,y-pad),w+2*pad,h+2*pad],appearance_score=r['score']));last=r['frame']
 return dict(method='reference foreground/background HSV evidence + ambiguity rejection + three-frame confirmation; proposals need segmentation and visual validation',source_sha256=track['source_sha256'],records=rows,seeds=seeds)
