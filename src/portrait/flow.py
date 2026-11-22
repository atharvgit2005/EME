"""Short body-measurement gaps bridged by measured image motion, never extrapolation."""
import cv2,numpy as np

def track_body(previous,current,body,width,height):
 h,w=previous.shape;sx=w/width;sy=h/height
 mask=np.zeros_like(previous);x0=max(0,int(body['left']*sx));x1=min(w,int(body['right']*sx));y0=max(0,int(body['headTop']*sy));y1=min(h,int((body['shoulderY']+(body['right']-body['left'])*.3)*sy));mask[y0:y1,x0:x1]=255
 pts=cv2.goodFeaturesToTrack(previous,maxCorners=100,qualityLevel=.02,minDistance=5,mask=mask)
 if pts is None or len(pts)<12:return None
 forward,status,error=cv2.calcOpticalFlowPyrLK(previous,current,pts,None,winSize=(21,21),maxLevel=3)
 if forward is None:return None
 back,bs,be=cv2.calcOpticalFlowPyrLK(current,previous,forward,None,winSize=(21,21),maxLevel=3)
 if back is None:return None
 good=(status.ravel()==1)&(bs.ravel()==1)&(np.linalg.norm(back-pts,axis=2).ravel()<1)&(error.ravel()<20)
 if good.sum()<12:return None
 a,inliers=cv2.estimateAffinePartial2D(pts[good],forward[good],method=cv2.RANSAC,ransacReprojThreshold=1.5)
 if a is None or inliers.sum()<12 or inliers.mean()<.8:return None
 scale=float(np.hypot(a[0,0],a[1,0]));angle=abs(float(np.arctan2(a[1,0],a[0,0])))
 if not .97<=scale<=1.03 or angle>.025 or np.linalg.norm(a[:,2])>min(w,h)*.06:return None
 coords=np.array([[body['left'],body['shoulderY']],[body['right'],body['shoulderY']],[(body['left']+body['right'])/2,body['headTop']]])*[sx,sy]
 transformed=(coords@a[:,:2].T+a[:,2])/[sx,sy]
 p={'left':float(transformed[0,0]),'right':float(transformed[1,0]),'headTop':float(transformed[2,1]),'shoulderY':float(transformed[:2,1].mean()),'confidence':body['confidence']*.99,'measurementMethod':'forward_backward_optical_flow','trackedFeatures':int(inliers.sum()),'maxForwardBackwardErrorPixels':float(np.linalg.norm(back[good]-pts[good],axis=2).max())}
 if p['left']<0 or p['right']>width or p['right']<=p['left'] or p['headTop']<0 or not p['headTop']<p['shoulderY']<height or p['confidence']<.65:return None
 return p
