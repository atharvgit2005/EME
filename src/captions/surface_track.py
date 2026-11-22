"""Source-bound planar tracking for flat caption attachment.

A selected reference polygon defines a textured, approximately rigid surface.
Each frame is matched directly to that reference, avoiding accumulated flow drift.
Missing evidence stays missing; this is not automatic plane discovery or a 3D solve.
"""
from pathlib import Path
import hashlib,json
import cv2
import numpy as np


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def project_points(points, matrix):
    return cv2.perspectiveTransform(np.float32(points).reshape(-1,1,2),np.float64(matrix)).reshape(-1,2)


def track(source, polygon, reference_frame=0, track_id="surface-1", feature_budget=2400):
    cap=cv2.VideoCapture(str(source));frames=[]
    while True:
        ok,frame=cap.read()
        if not ok:break
        frames.append(frame)
    fps=cap.get(cv2.CAP_PROP_FPS);cap.release()
    if not frames or not 0<=reference_frame<len(frames):raise ValueError("Invalid reference frame")
    h,w=frames[0].shape[:2];poly=np.float32(polygon)
    if poly.shape!=(4,2) or not np.isfinite(poly).all() or not cv2.isContourConvex(poly):raise ValueError("Convex reference quadrilateral required")
    if (poly<0).any() or (poly[:,0]>=w).any() or (poly[:,1]>=h).any():raise ValueError("Reference outside footage")
    area=abs(cv2.contourArea(poly));mask=np.zeros((h,w),np.uint8);cv2.fillConvexPoly(mask,np.int32(poly),255)
    detector=cv2.SIFT_create(nfeatures=feature_budget,contrastThreshold=.012,edgeThreshold=12)
    keys,desc=detector.detectAndCompute(cv2.cvtColor(frames[reference_frame],cv2.COLOR_BGR2GRAY),mask)
    matcher=cv2.BFMatcher(cv2.NORM_L2);records=[]
    for i,frame in enumerate(frames):
        row={'frame':i,'seconds':i/fps,'observed':False,'homography':None,'reason':'insufficient_reference_texture'}
        if desc is not None and len(keys)>=12:
            target,td=detector.detectAndCompute(cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY),None)
            if td is None or len(target)<12:row['reason']='insufficient_frame_texture'
            else:
                matches=[m[0] for m in matcher.knnMatch(desc,td,k=2) if len(m)==2 and m[0].distance<.72*m[1].distance]
                # One target feature cannot support several reference points.
                used=set();unique=[]
                for m in sorted(matches,key=lambda m:m.distance):
                    if m.trainIdx not in used:unique.append(m);used.add(m.trainIdx)
                unique.sort(key=lambda m:m.queryIdx);row['matches']=len(unique);row['reason']='insufficient_matches'
                if len(unique)>=16:
                    src=np.float32([keys[m.queryIdx].pt for m in unique]);dst=np.float32([target[m.trainIdx].pt for m in unique])
                    test=np.arange(len(src))%4==0;fit=~test
                    matrix,inliers=cv2.findHomography(src[fit],dst[fit],cv2.RANSAC,1.8,maxIters=3000,confidence=.995)
                    row['reason']='unstable_geometry'
                    if matrix is not None and inliers is not None and np.isfinite(matrix).all():
                        ins=inliers.ravel().astype(bool);support=int(ins.sum());coverage=abs(cv2.contourArea(cv2.convexHull(src[fit][ins])))/area if support>=3 else 0
                        errors=np.linalg.norm(project_points(src[test],matrix)-dst[test],axis=1);med=float(np.median(errors));p90=float(np.percentile(errors,90));quad=project_points(poly,matrix)
                        scale=abs(cv2.contourArea(quad))/area;convex=bool(cv2.isContourConvex(quad));ratio=support/max(1,int(fit.sum()))
                        row.update(inliers=support,inlier_ratio=round(ratio,4),support_coverage=round(coverage,4),holdout_median_px=round(med,4),holdout_p90_px=round(p90,4),projected_polygon=quad.tolist())
                        if support>=10 and ratio>=.65 and coverage>=.08 and med<=1.5 and p90<=3 and convex and .15<=scale<=6:
                            row.update(observed=True,homography=matrix.tolist(),reason=None)
                        else:row['reason']='insufficient_geometric_agreement'
        records.append(row)
    return {'schema_version':'eme.surface-track.v1','id':track_id,'source_sha256':sha(source),'width':w,'height':h,'frames':len(frames),'fps':fps,'reference_frame':reference_frame,'reference_polygon':poly.tolist(),'reference_features':len(keys),'method':'Direct SIFT reference matching + RANSAC homography + held-out correspondence check','heldout_error_is_ground_truth':False,'automatic_surface_discovery':False,'camera_solve':False,'lost_policy':'No stale transform or interpolation','records':records}


def validate_binding(doc,source,width,height,frames,fps):
    if doc.get('schema_version')!='eme.surface-track.v1' or doc['source_sha256']!=sha(source):raise ValueError('Track source binding mismatch')
    if (doc['width'],doc['height'],doc['frames'])!=(width,height,frames) or abs(doc['fps']-fps)>1e-5:raise ValueError('Track timing/geometry mismatch')
    if len(doc['records'])!=frames or [r['frame'] for r in doc['records']]!=list(range(frames)):raise ValueError('Incomplete or duplicate tracking frames')
    for r in doc['records']:
        if r['observed']:
            m=np.asarray(r['homography'],dtype=float)
            if m.shape!=(3,3) or not np.isfinite(m).all() or abs(np.linalg.det(m))<1e-9:raise ValueError('Invalid observed homography')
        elif r['homography'] is not None:raise ValueError('Unobserved frame carries a transform')
    return True


def track_flow(source, polygon, reference_frame, track_id):
    """Direct reference-to-frame LK, checked in reverse; no chained drift.

    Suitable for modest motion. Large rotations, blur and occlusion may fail.
    Held-out reprojection checks are diagnostics, not manual ground truth.
    """
    cap=cv2.VideoCapture(str(source));frames=[]
    while True:
        ok,frame=cap.read()
        if not ok:break
        frames.append(cv2.cvtColor(frame,cv2.COLOR_BGR2GRAY))
    fps=cap.get(cv2.CAP_PROP_FPS);cap.release()
    if not frames or not 0<=reference_frame<len(frames):raise ValueError('Invalid reference frame')
    h,w=frames[0].shape;poly=np.float32(polygon)
    if poly.shape!=(4,2) or not np.isfinite(poly).all() or not cv2.isContourConvex(poly):raise ValueError('Convex reference quadrilateral required')
    if (poly<0).any() or (poly[:,0]>=w).any() or (poly[:,1]>=h).any():raise ValueError('Reference outside footage')
    area=abs(cv2.contourArea(poly));mask=np.zeros((h,w),np.uint8);cv2.fillConvexPoly(mask,np.int32(poly),255)
    ref=frames[reference_frame]
    points=cv2.goodFeaturesToTrack(ref,maxCorners=300,qualityLevel=.015,minDistance=5,mask=mask,blockSize=7)
    params=dict(winSize=(25,25),maxLevel=4,criteria=(cv2.TERM_CRITERIA_EPS|cv2.TERM_CRITERIA_COUNT,40,.01))
    records=[]
    for i,frame in enumerate(frames):
        row={'frame':i,'seconds':i/fps,'observed':False,'homography':None,'reason':'insufficient_reference_texture'}
        if points is not None and len(points)>=20:
            dst,status,err=cv2.calcOpticalFlowPyrLK(ref,frame,points,None,**params)
            back,bs,be=cv2.calcOpticalFlowPyrLK(frame,ref,dst,None,**params)
            fb=np.linalg.norm(points-back,axis=2).ravel();xy=dst.reshape(-1,2)
            good=(status.ravel()==1)&(bs.ravel()==1)&(fb<=.75)&(err.ravel()<22)&(xy[:,0]>=0)&(xy[:,0]<w)&(xy[:,1]>=0)&(xy[:,1]<h)
            src=points.reshape(-1,2)[good];dst=xy[good];row.update(matches=len(src),reason='insufficient_flow_evidence')
            if len(src)>=20:
                test=np.arange(len(src))%4==0;fit=~test
                matrix,inliers=cv2.findHomography(src[fit],dst[fit],cv2.RANSAC,1.5,maxIters=3000,confidence=.995)
                if matrix is not None and inliers is not None and np.isfinite(matrix).all():
                    ins=inliers.ravel().astype(bool);support=int(ins.sum());coverage=abs(cv2.contourArea(cv2.convexHull(src[fit][ins])))/area if support>=3 else 0
                    errors=np.linalg.norm(project_points(src[test],matrix)-dst[test],axis=1);med=float(np.median(errors));p90=float(np.percentile(errors,90));quad=project_points(poly,matrix)
                    scale=abs(cv2.contourArea(quad))/area;ratio=support/max(1,int(fit.sum()))
                    row.update(inliers=support,inlier_ratio=round(ratio,4),support_coverage=round(coverage,4),holdout_median_px=round(med,4),holdout_p90_px=round(p90,4),projected_polygon=quad.tolist(),fb_p90_px=round(float(np.percentile(fb[good],90)),4))
                    if support>=15 and ratio>=.8 and coverage>=.12 and med<=1 and p90<=2 and cv2.isContourConvex(quad) and .25<=scale<=4:
                        row.update(observed=True,homography=matrix.tolist(),reason=None)
                    else:row['reason']='insufficient_geometric_agreement'
        records.append(row)
    return {'schema_version':'eme.surface-track.v1','id':track_id,'source_sha256':sha(source),'width':w,'height':h,'frames':len(frames),'fps':fps,'reference_frame':reference_frame,'reference_polygon':poly.tolist(),'reference_features':0 if points is None else len(points),'method':'Direct reference optical flow + forward/backward + RANSAC + held-out reprojection; no chained transforms','heldout_error_is_ground_truth':False,'automatic_surface_discovery':False,'camera_solve':False,'lost_policy':'No stale transform or interpolation','records':records}
