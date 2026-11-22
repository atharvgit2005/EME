"""Opt-in angular gaze preview using existing pretrained weights; never training.
Landmark extraction geometry follows gaze-correction-cam (BSD notice alongside).
No camera-contact truth is inferred from iris coordinates.
"""
import hashlib,json,os,subprocess,sys
from pathlib import Path
import cv2,numpy as np
os.environ.setdefault('TF_CPP_MIN_LOG_LEVEL','2')

def sha(p):
 h=hashlib.sha256()
 with open(p,'rb') as f:
  for b in iter(lambda:f.read(1048576),b''):h.update(b)
 return h.hexdigest()
class Eyes:
 def __init__(self,root):
  import tensorflow as tf
  self.tf=tf;self.models={}
  manifest=json.loads(Path(__file__).with_name('gaze-model.json').read_text())
  for file,h in manifest['files'].items():
   if sha(Path(root)/file)!=h:raise ValueError('GAZE_MODEL_CHANGED')
  for side in ('L','R'):
   g=tf.Graph();p=str(Path(root)/side/side)
   with g.as_default():saver=tf.compat.v1.train.import_meta_graph(p+'.meta',clear_devices=True)
   session=tf.compat.v1.Session(graph=g,config=tf.compat.v1.ConfigProto(device_count={'GPU':0},intra_op_parallelism_threads=2,inter_op_parallelism_threads=2))
   with g.as_default():saver.restore(session,p) # No initializer/optimizer ever run; missing checkpoint is fatal.
   self.models[side]=(session,g)
 def infer(self,side,image,anchor,angles):
  s,g=self.models[side]
  # Original graph splits a batch between two towers. Duplicate input and fetch
  # only tower 0's prediction. phase_train=False uses stored normalization stats.
  feed={'inputs/input_img:0':np.stack([image,image]),'inputs/input_fp:0':np.stack([anchor,anchor]),'inputs/input_ang:0':[angles,angles],'model_control/phase_train:0':False}
  return s.run(g.get_tensor_by_name('tower_0/warping_model/apply_lcm/Add:0'),{g.get_tensor_by_name(k):v for k,v in feed.items()})[0]
 def close(self):
  for s,g in self.models.values():s.close()

def prepare_eye(frame,eye,side):
 pts=np.array(eye['landmarks']);cx,cy=eye['center'];half=abs(pts[3,0]-pts[0,0])*.75;h=1.5*half
 x0,x1=int(cx-half),int(cx+half);y0,y1=int(cy-h*7/12),int(cy+h*5/12)
 if min(x0,y0)<0 or x1>frame.shape[1] or y1>frame.shape[0] or x1-x0<12 or y1-y0<8:return None
 patch=frame[y0:y1,x0:x1];seq=[3,2,1,0,5,4] if side=='L' else list(range(6));yy,xx=np.mgrid[:48,:64];channels=[]
 for i in seq:
  x=int((pts[i,0]-x0)*64/(x1-x0));y=int((pts[i,1]-y0)*48/(y1-y0));channels.extend([xx-x,yy-y])
 return cv2.resize(patch,(64,48)).astype(np.float32)/255,np.stack(channels,axis=2).astype(np.float32),(x0,y0,x1,y1)

def run(q):
 e=q['evidence'];source=Path(q['path']);out=Path(q['output']);angles=q['angles']
 if not q.get('enabled'):raise ValueError('GAZE_EXPLICIT_OPT_IN_REQUIRED')
 if len(angles)!=2 or any(not isinstance(x,(float,int)) or not np.isfinite(x) or abs(x)>10 for x in angles):raise ValueError('GAZE_ANGLES_REQUIRE_MINUS10_TO10')
 if sha(source)!=e['sourceSha256'] or e['status']!='complete' or e['variableFrameRate']:raise ValueError('GAZE_SOURCE_BINDING')
 if out.exists() or source.resolve()==out.resolve():raise ValueError('GAZE_OUTPUT_EXISTS')
 rows=e['subjects'].get(q.get('subjectId') or e['defaultSubjectId'],[]);by={r['frame']:r.get('face') for r in rows};n=e['frameCount'];fps=e['fps']['num']/e['fps']['den'];w,h=e['width'],e['height']
 safe=[];reasons=[]
 for i in range(n):
  f=by.get(i);reason='missing_face' if not f else 'blink' if f['blink'] else 'head_pose' if f['yawProxy']>.40 or abs(f['rollDegrees'])>18 else 'small_eyes' if min(x['width'] for x in f['eyes'])<12 else None
  safe.append(reason is None);reasons.append(reason)
 # Suppress correction across blink/uncertain transitions and ease it in/out.
 radius=max(1,round(fps*.08));strength=[]
 for i in range(n):
  distance=min([abs(j-i) for j in range(max(0,i-radius*3),min(n,i+radius*3+1)) if not safe[j]] or [radius*3])
  strength.append(max(0,min(1,(distance-radius)/max(1,radius))))
 if not any(angles):strength=[0]*n
 model=Eyes(q['weights']) if any(strength) else None
 decoder=subprocess.Popen(['ffmpeg','-v','error','-i',str(source),'-an','-fps_mode','passthrough','-pix_fmt','bgr24','-f','rawvideo','-'],stdout=subprocess.PIPE)
 out.parent.mkdir(parents=True,exist_ok=True)
 encoder=subprocess.Popen(['ffmpeg','-v','error','-f','rawvideo','-pixel_format','bgr24','-video_size',f'{w}x{h}','-framerate',f"{e['fps']['num']}/{e['fps']['den']}",'-i','pipe:0','-i',str(source),'-map','0:v:0','-map','1:a?','-c:v','ffv1','-pix_fmt','bgr0','-c:a','copy','-map_metadata','-1','-n',str(out)],stdin=subprocess.PIPE,stderr=subprocess.PIPE)
 records=[];complete=False
 try:
  for i in range(n):
   data=decoder.stdout.read(w*h*3)
   if len(data)!=w*h*3:raise ValueError('GAZE_FRAME_COUNT')
   original=np.frombuffer(data,dtype=np.uint8).reshape(h,w,3);frame=original.copy();boxes=[]
   if strength[i]>0:
    f=by[i];prepared=[prepare_eye(frame,eye,side) for eye,side in zip(f['eyes'],('R','L'))]
    if all(p is not None for p in prepared):
     for eye,side,p in zip(f['eyes'],('R','L'),prepared):
      image,anchor,(x0,y0,x1,y1)=p;prediction=model.infer(side,image,anchor,angles)
      if not np.isfinite(prediction).all():raise ValueError('GAZE_NONFINITE_PREDICTION')
      pred=cv2.resize(np.clip(prediction*255,0,255).astype(np.uint8),(x1-x0,y1-y0));mask=np.zeros((y1-y0,x1-x0),np.float32)
      pts=np.round(np.array(eye['landmarks'])-[x0,y0]).astype(np.int32);cv2.fillConvexPoly(mask,cv2.convexHull(pts),1)
      mask=cv2.GaussianBlur(mask,(5,5),0)*strength[i]*.65
      frame[y0:y1,x0:x1]=np.round(pred*mask[:,:,None]+frame[y0:y1,x0:x1]*(1-mask[:,:,None])).astype(np.uint8);boxes.append([x0,y0,x1,y1])
   records.append({'frame':i,'strength':strength[i] if boxes else 0,'skipReason':reasons[i] or ('transition_or_zero' if not boxes else None),'boxes':boxes,'changedPixels':int(np.any(frame!=original,axis=2).sum())})
   encoder.stdin.write(frame.tobytes())
  if decoder.stdout.read(1):raise ValueError('GAZE_EXTRA_FRAMES')
  encoder.stdin.close();err=encoder.stderr.read().decode()
  if decoder.wait()!=0 or encoder.wait()!=0:raise ValueError('GAZE_RENDER_FAILED '+err[-500:])
  if sha(source)!=e['sourceSha256']:raise ValueError('GAZE_SOURCE_CHANGED')
  complete=True
 finally:
  for p in (decoder,encoder):
   if p.poll() is None:p.kill();p.wait()
  if model:model.close()
  if not complete:out.unlink(missing_ok=True)
 return {'output':str(out),'sha256':sha(out),'sourceSha256':e['sourceSha256'],'frameCount':n,'fps':e['fps'],'angles':angles,'frames':records,'correctedFrames':sum(bool(r['boxes']) for r in records),'training':False,'status':'experimental_preview_requires_visual_review','cameraContactValidated':False,'warning':'Angular redirection only. Recorded footage has no calibrated gaze target; automatic camera-contact estimation is not provided. Blink/pose gates are estimates, not proof of identity or gaze accuracy.'}
if __name__=='__main__':
 try:print(json.dumps(run(json.load(sys.stdin)),separators=(',',':')))
 except Exception as e:print(json.dumps({'error':str(e)}));sys.exit(1)
