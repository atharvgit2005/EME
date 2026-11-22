"""Source-bound person matte for caption occlusion. No inpainting or camera solve."""
import json, hashlib, sys
from pathlib import Path
import cv2
import numpy as np
import mediapipe as mp

def build(source, model, output):
    source, output = Path(source), Path(output)
    output.mkdir(parents=True, exist_ok=False)
    cap = cv2.VideoCapture(str(source)); fps = cap.get(cv2.CAP_PROP_FPS)
    options = mp.tasks.vision.PoseLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_path=str(model)),
        running_mode=mp.tasks.vision.RunningMode.VIDEO, num_poses=1,
        output_segmentation_masks=True)
    records=[]; previous=None
    with mp.tasks.vision.PoseLandmarker.create_from_options(options) as detector:
        while True:
            ok, frame=cap.read()
            if not ok: break
            i=len(records); h,w=frame.shape[:2]
            result=detector.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB,data=cv2.cvtColor(frame,cv2.COLOR_BGR2RGB)),round(i*1000/fps))
            if not result.segmentation_masks or len(result.segmentation_masks)!=1:
                raise ValueError(f'Missing foreground observation at frame {i}; no inferred substitute')
            mask=cv2.resize(result.segmentation_masks[0].numpy_view(),(w,h))
            # Preserve soft edge confidence; no temporal smoothing that could trail motion.
            a=np.round(np.clip(mask,0,1)*255).astype(np.uint8)
            path=output/f'{i:06d}.png'; cv2.imwrite(str(path),a)
            records.append({'frame':i,'coverage':float((a>127).mean()),'change':None if previous is None else float(np.abs(a.astype(float)-previous).mean()/255), 'sha256':hashlib.sha256(path.read_bytes()).hexdigest()})
            previous=a.astype(float)
    cap.release()
    info={'source_sha256':hashlib.sha256(source.read_bytes()).hexdigest(),'fps':fps,'frames':len(records),'width':w,'height':h,'method':'MediaPipe pose soft segmentation on every frame','model_sha256':hashlib.sha256(Path(model).read_bytes()).hexdigest(),'records':records,'limitations':'Estimated matte; hair detail and temporal edges require visual review. No depth or camera tracking.'}
    (output/'manifest.json').write_text(json.dumps(info,indent=2))
    return info

if __name__=='__main__':
    build(*sys.argv[1:])
