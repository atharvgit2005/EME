import sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/captions'))
from cinematic import interpolate,validate,occlude_caption
from PIL import Image
import numpy as np
class Tests(unittest.TestCase):
 def test_foreground_mask_occludes_only_matching_pixels(self):
  layer=Image.new('RGBA',(3,1),(255,100,10,200));mask=np.array([[0,128,255]],np.uint8)
  result=np.asarray(occlude_caption(layer,mask))
  self.assertEqual(result[0,:,3].tolist(),[200,100,0])
  self.assertEqual(result[0,1,:3].tolist(),[255,100,10])
  with self.assertRaises(ValueError):occlude_caption(layer,np.zeros((2,3),np.uint8))
 def test_easing_endpoints_and_midpoint(self):
  a=dict(frame=0,opacity=0,scale=.8,dx=-10,dy=20,ease='linear');b=dict(frame=10,opacity=1,scale=1,dx=0,dy=0,ease='smoothstep')
  self.assertEqual(interpolate([a,b],0)['opacity'],0)
  self.assertAlmostEqual(interpolate([a,b],5)['opacity'],.5)
  self.assertAlmostEqual(interpolate([a,b],2)['opacity'],.104)
  self.assertEqual(interpolate([a,b],50)['opacity'],1)
 def test_wrong_project_and_unavailable_tool(self):
  p=dict(schema_version='eme.cinematic.v1',project_id='p',decision='requires_tool',caption=None,reason='No matte')
  validate(p,dict(project_id='p'))
  with self.assertRaises(ValueError):validate(p,dict(project_id='wrong'))
if __name__=='__main__':unittest.main()
