"""Single-person segmentation for caption placement, using existing EME pose assets.
No identity claim is made when zero or multiple people are detected.
"""
from pathlib import Path
import cv2,mediapipe as mp,numpy as np,json,hashlib

def measure(source,output,model,track_id):
 output=Path(output);output.mkdir(parents=True,exist_ok=False);(output/'masks').mkdir();cap=cv2.VideoCapture(str(source));fps=cap.get(5);w=int(cap.get(3));h=int(cap.get(4));n=int(cap.get(7));rows=[]
 opts=mp.tasks.vision.PoseLandmarkerOptions(base_options=mp.tasks.BaseOptions(model_asset_path=str(model)),running_mode=mp.tasks.vision.RunningMode.VIDEO,num_poses=3,output_segmentation_masks=True,min_pose_detection_confidence=.5,min_pose_presence_confidence=.5,min_tracking_confidence=.5)
 with mp.tasks.vision.PoseLandmarker.create_from_options(opts) as detector:
  for i in range(n):
   ok,b=cap.read()
   if not ok:raise ValueError('Source decode')
   result=detector.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB,data=cv2.cvtColor(b,cv2.COLOR_BGR2RGB)),round(i/fps*1000));row=dict(frame=i,observed=False,bbox=None,reason='missing_or_ambiguous_person')
   if len(result.pose_landmarks)==1:
    mask=(np.squeeze(result.segmentation_masks[0].numpy_view())>.5).astype('uint8')*255;ys,xs=np.where(mask>0)
    if len(xs)>32:
     p=output/'masks'/f'{i:06}.png';cv2.imwrite(str(p),mask);row.update(observed=True,bbox=[int(xs.min()),int(ys.min()),int(xs.max()-xs.min()+1),int(ys.max()-ys.min()+1)],mask_path=str(p.resolve()),mask_sha256=hashlib.sha256(p.read_bytes()).hexdigest(),reason=None)
   rows.append(row)
 cap.release();doc=dict(schema_version='eme.object-track.v1',id=track_id,source_sha256=hashlib.sha256(Path(source).read_bytes()).hexdigest(),width=w,height=h,frames=n,fps=fps,reference_frame=0,reference_bbox=rows[0]['bbox'],mask_available=True,method='MediaPipe full pose per decoded frame; unique-person segmentation bounds; multiple/missing detections withheld',records=rows)
 (output/'track.json').write_text(json.dumps(doc,indent=2));return doc
