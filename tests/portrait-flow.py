import sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/portrait'))
import cv2,numpy as np
from flow import track_body
class FlowTest(unittest.TestCase):
 def test_measured_translation_and_absence(self):
  rng=np.random.default_rng(71);a=rng.integers(0,256,(240,320),dtype=np.uint8);a=cv2.GaussianBlur(a,(5,5),0);b=cv2.warpAffine(a,np.float32([[1,0,3],[0,1,2]]),(320,240));body={'left':80,'right':240,'headTop':30,'shoulderY':140,'confidence':.9};r=track_body(a,b,body,320,240)
  self.assertIsNotNone(r);self.assertAlmostEqual(r['left'],83,delta=.3);self.assertAlmostEqual(r['headTop'],32,delta=.3);self.assertGreaterEqual(r['trackedFeatures'],12)
  self.assertIsNone(track_body(a,np.zeros_like(a),body,320,240));self.assertIsNone(track_body(np.zeros_like(a),b,body,320,240))
if __name__=='__main__':unittest.main()
