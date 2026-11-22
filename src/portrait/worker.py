"""Decoded-frame body observations, never an editorial decision or a crop label."""
import hashlib
import json
import math
from pathlib import Path
import signal
import subprocess
import sys
from contextlib import ExitStack
from fractions import Fraction
from flow import track_body

import cv2
import mediapipe as mp
import numpy as np


def sha(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1048576), b''):
            h.update(chunk)
    return h.hexdigest()


def probe(path):
    args = ['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_streams', '-show_frames',
            '-show_entries', 'stream=width,height,r_frame_rate,avg_frame_rate,time_base:stream_tags=rotate:stream_side_data=rotation:frame=best_effort_timestamp', '-of', 'json', path]
    p = json.loads(subprocess.check_output(args, timeout=120))
    s = p['streams'][0]
    fps = Fraction(s['r_frame_rate'])
    if fps <= 0 or fps > 120:
        raise ValueError('PORTRAIT_UNSUPPORTED_FRAME_RATE')
    timebase = Fraction(s['time_base'])
    pts = [int(f['best_effort_timestamp']) for f in p['frames']]
    if not pts or len(pts) > 72000 or len(pts) / fps > 600:
        raise ValueError('PORTRAIT_SOURCE_DURATION_LIMIT')
    # WebM often quantizes 60fps timestamps to alternating 16/17ms ticks.
    tolerance = max(timebase, Fraction(1, 1000000))
    vfr = any(b <= a for a, b in zip(pts, pts[1:])) or any(
        abs((v - pts[0]) * timebase - Fraction(i) / fps) > tolerance for i, v in enumerate(pts))
    rotation = int(s.get('tags', {}).get('rotate', 0))
    rotation = next((int(x['rotation']) for x in s.get('side_data_list', []) if 'rotation' in x), rotation)
    return s, fps, pts, timebase, vfr, rotation


def measure(result, w, h, decoded_width, decoded_height):
    people = []
    for j, lm in enumerate(result.pose_landmarks):
        sh = sorted([lm[11], lm[12]], key=lambda p: p.x)
        confidence = min(min(p.visibility, p.presence) for p in sh)
        if confidence < .65 or any(not 0 <= p.x <= 1 or not 0 <= p.y <= 1 for p in sh):
            continue
        left_joint, right_joint = sh[0].x * decoded_width, sh[1].x * decoded_width
        span = right_joint - left_joint
        if span < 20:
            continue
        cy = (sh[0].y + sh[1].y) * decoded_height / 2
        cx = (left_joint + right_joint) / 2
        mask = cv2.resize(result.segmentation_masks[j].numpy_view(), (decoded_width, decoded_height)) > .5
        y0 = max(0, int(min(p.y for p in sh) * decoded_height))
        y1 = min(decoded_height, int(max(p.y for p in sh) * decoded_height + .16 * span))
        x0 = max(0, int(cx - .9 * span)); x1 = min(decoded_width, int(cx + .9 * span))
        yy, xx = np.where(mask[y0:y1, x0:x1])
        if len(xx) < 20:
            continue
        left = float(np.quantile(xx, .01)) + x0
        right = float(np.quantile(xx, .99)) + x0 + 1
        head = mask[:max(1, y0), max(0, int(left_joint)):min(decoded_width, int(right_joint) + 1)]
        hy, hx = np.where(head)
        if not len(hy) or right <= left:
            continue
        top = max(0, float(np.quantile(hy, .01)) - 4)
        if top >= cy:
            continue
        people.append({'left': round(left * w / decoded_width, 3), 'right': round(right * w / decoded_width, 3),
                       'headTop': round(top * h / decoded_height, 3), 'shoulderY': round(cy * h / decoded_height, 3),
                       'confidence': round(confidence, 4)})
    return people


def face_outline(result, person, w, h):
    # Caption placement needs the detected face outline, even when individual
    # eyes are too small for reliable eye tracking or gaze correction.
    matches=[]
    for lm in result.face_landmarks:
        nose=lm[1];span=person['right']-person['left']
        if person['left']-.2*span <= nose.x*w <= person['right']+.2*span and person['headTop'] <= nose.y*h <= person['shoulderY']:
            points=np.array([[p.x*w,p.y*h] for p in lm[:468]])
            matches.append({'left':round(max(0,float(points[:,0].min())),3),'top':round(max(0,float(points[:,1].min())),3),
                            'right':round(min(w,float(points[:,0].max())),3),'bottom':round(min(h,float(points[:,1].max())),3)})
    return matches[0] if len(matches)==1 else None


def face_observation(result, person, w, h):
    matches=[]
    for index,lm in enumerate(result.face_landmarks):
        nose=lm[1];span=person['right']-person['left']
        if not person['left']-.2*span <= nose.x*w <= person['right']+.2*span or not person['headTop'] <= nose.y*h <= person['shoulderY']:
            continue
        eyes=[]
        for indices,iris_index in [([33,160,158,133,153,144],468),([362,385,387,263,373,380],473)]:
            points=np.array([[lm[k].x*w,lm[k].y*h] for k in indices]);width=float(np.linalg.norm(points[0]-points[3]))
            if width<8:break
            ear=float((np.linalg.norm(points[1]-points[5])+np.linalg.norm(points[2]-points[4]))/(2*width))
            center=(points[0]+points[3])/2;iris=np.array([lm[iris_index].x*w,lm[iris_index].y*h])
            eyes.append({'landmarks':points.round(3).tolist(),'center':center.round(3).tolist(),'iris':iris.round(3).tolist(),'width':round(width,3),'openness':round(ear,4)})
        if len(eyes)!=2:continue
        centers=np.array([e['center'] for e in eyes]);eye_center=centers.mean(axis=0);dist=float(np.linalg.norm(centers[0]-centers[1]))
        # Pose estimate from face geometry; not a calibrated gaze-angle estimate.
        yaw_proxy=abs(nose.x*w-eye_center[0])/max(dist,1)
        face_points=np.array([[p.x*w,p.y*h] for p in lm[:468]])
        face_box={'left':round(max(0,float(face_points[:,0].min())),3),'top':round(max(0,float(face_points[:,1].min())),3),
                  'right':round(min(w,float(face_points[:,0].max())),3),'bottom':round(min(h,float(face_points[:,1].max())),3)}
        matches.append({'eyes':eyes,'eyeCenter':eye_center.round(3).tolist(),'bounds':face_box,'chinY':round(lm[152].y*h,3),'rollDegrees':round(math.degrees(math.atan2(centers[1,1]-centers[0,1],centers[1,0]-centers[0,0])),3),
                        'yawProxy':round(yaw_proxy,4),'blink':any(e['openness']<.17 for e in eyes),'coordinateSpace':'source_pixels','gazeAngleCalibrated':False})
    return matches[0] if len(matches)==1 else None


def analyze(request):
    path, model = request['path'], request['model']
    source_hash = sha(path)
    if source_hash != request['sourceSha256']:
        raise ValueError('PORTRAIT_SOURCE_CHANGED')
    s, fps, pts, timebase, vfr, rotation = probe(path)
    w, h = s['width'], s['height']
    if min(w, h) < 32 or max(w, h) > 7680:
        raise ValueError('PORTRAIT_UNSUPPORTED_DIMENSIONS')
    base = {'schemaVersion': 1, 'sourceSha256': source_hash, 'coordinateSpace': 'source_pixels',
            'width': w, 'height': h, 'fps': {'num': fps.numerator, 'den': fps.denominator},
            'frameCount': len(pts), 'variableFrameRate': vfr, 'subjects': {}, 'defaultSubjectId': None,
            'producer': {'method': 'MediaPipe pose + segmentation; shoulder-band 1/99 percentiles',
                         'mediapipeVersion': mp.__version__, 'modelSha256': sha(model), 'device': 'CPU',
                         'workerSha256': sha(__file__), 'frameSampling': 'every decoded frame', 'gapTracking': 'up to 3 frames of forward/backward image motion with a fresh matching face; no extrapolation', 'flowWorkerSha256':sha(Path(__file__).with_name('flow.py'))},
            'timing': {'firstPts': pts[0], 'timeBase': str(timebase), 'maxCfrDeviationSeconds':
                       float(max(abs((v - pts[0]) * timebase - Fraction(i) / fps) for i, v in enumerate(pts)))},
            'limitations': 'Estimated anatomy, not identity recognition or human approval. No interpolation across missing observations.'}
    if vfr or rotation % 360:
        base.update(status='unsupported', reason='variable_frame_rate' if vfr else 'display_rotation')
        return base
    dw = min(w, 960); dh = max(2, round(h * dw / w / 2) * 2)
    decoder = subprocess.Popen(['ffmpeg', '-v', 'error', '-noautorotate', '-i', path, '-map', '0:v:0', '-an',
                                '-vf', f'scale={dw}:{dh}', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
                               stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    def stop(*_):
        decoder.terminate()
        raise InterruptedError('PORTRAIT_CANCELLED')
    signal.signal(signal.SIGTERM, stop)
    options = mp.tasks.vision.PoseLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_path=model, delegate=mp.tasks.BaseOptions.Delegate.CPU),
        running_mode=mp.tasks.vision.RunningMode.VIDEO, num_poses=2,
        min_pose_detection_confidence=.5, min_pose_presence_confidence=.5, min_tracking_confidence=.5,
        output_segmentation_masks=True)
    missing, multiple, cuts = [], [], []
    current_id = None; next_id = 1; last_good = -100000; last_center = None; previous = None
    i = 0; previous_gray=None; previous_body=None; flow_gap=0
    try:
        with ExitStack() as stack:
            landmarker=stack.enter_context(mp.tasks.vision.PoseLandmarker.create_from_options(options))
            face_model=None
            if request.get('faceModel'):
                opts=mp.tasks.vision.FaceLandmarkerOptions(base_options=mp.tasks.BaseOptions(model_asset_path=request['faceModel'],delegate=mp.tasks.BaseOptions.Delegate.CPU),running_mode=mp.tasks.vision.RunningMode.VIDEO,num_faces=2,min_face_detection_confidence=.65,min_face_presence_confidence=.65,min_tracking_confidence=.65)
                face_model=stack.enter_context(mp.tasks.vision.FaceLandmarker.create_from_options(opts))
                base['producer']['faceModelSha256']=sha(request['faceModel'])
            while True:
                data = decoder.stdout.read(dw * dh * 3)
                if not data:
                    break
                if len(data) != dw * dh * 3 or i >= len(pts):
                    raise ValueError('PORTRAIT_DECODE_FRAME_MISMATCH')
                rgb = np.frombuffer(data, dtype=np.uint8).reshape(dh, dw, 3)
                small = cv2.resize(rgb, (64, 36)).astype(np.float32) / 255
                if previous is not None and float(np.mean(np.abs(small - previous))) > .22:
                    cuts.append(i); current_id = None; previous_body=None
                previous = small
                result = landmarker.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb),
                                                      round(float((pts[i] - pts[0]) * timebase) * 1000))
                people = measure(result, w, h, dw, dh)
                gray=cv2.cvtColor(rgb,cv2.COLOR_RGB2GRAY)
                face_result=face_model.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB,data=rgb),round(float((pts[i]-pts[0])*timebase)*1000)) if face_model and len(result.pose_landmarks)<=1 else None
                if not people and len(result.pose_landmarks)<=1 and previous_body is not None and previous_gray is not None and flow_gap<3 and face_result:
                    tracked=track_body(previous_gray,gray,previous_body,w,h)
                    # A fresh matching face must still be visible; textured background
                    # alone cannot certify that the person remains in the shot.
                    if tracked and face_observation(face_result,tracked,w,h):
                        people=[tracked];flow_gap+=1
                elif people:flow_gap=0
                # Never rank people by position/size and silently call the winner the speaker.
                if len(result.pose_landmarks) > 1:
                    multiple.append(i); current_id = None
                elif len(people) == 1:
                    p = people[0]; center = (p['left'] + p['right']) / 2
                    if face_result:
                        outline=face_outline(face_result,p,w,h)
                        if outline:p['faceBounds']=outline
                        face=face_observation(face_result,p,w,h)
                        if face:p['face']=face
                    if current_id is None or i - last_good > max(1, round(float(fps) * .5)) or (last_center is not None and abs(center - last_center) > w * .25):
                        current_id = f'person-{next_id}'; next_id += 1; base['subjects'][current_id] = []
                    base['subjects'][current_id].append({'frame': i, **p})
                    last_good = i; last_center = center
                else:
                    missing.append(i)
                previous_gray=gray;previous_body=people[0] if len(people)==1 and len(result.pose_landmarks)<=1 else None
                i += 1
                if i % 60 == 0:
                    print(json.dumps({'progress': i, 'total': len(pts)}), file=sys.stderr, flush=True)
        if decoder.wait(timeout=30) != 0 or i != len(pts):
            raise ValueError('PORTRAIT_DECODE_FRAME_MISMATCH')
    finally:
        decoder.stdout.close()
        if decoder.poll() is None:
            decoder.terminate(); decoder.wait(timeout=5)
    if sha(path) != source_hash:
        raise ValueError('PORTRAIT_SOURCE_CHANGED')
    ids = list(base['subjects'])
    base.update(status='complete', defaultSubjectId=ids[0] if len(ids) == 1 and not multiple and not cuts else None,
                coverage={'decodedFrames': i, 'observedFrames': sum(map(len, base['subjects'].values())),
                          'missingFrames': missing, 'multiplePeopleFrames': multiple, 'shotBoundaryFrames': cuts},
                selectionReason='One continuous observed person' if len(ids) == 1 and not multiple and not cuts else 'No unique continuous subject; explicit selection or another interval is required')
    return base


if __name__ == '__main__':
    try:
        print(json.dumps(analyze(json.load(sys.stdin)), separators=(',', ':')))
    except Exception as e:
        print(json.dumps({'error': str(e)}))
        sys.exit(1)
