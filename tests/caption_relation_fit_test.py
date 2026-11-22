import unittest,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/captions'))
from region_caption import relation_fits
class Tests(unittest.TestCase):
 def test_clamping_cannot_turn_above_into_overlap(self):
  self.assertFalse(relation_fits([80,25,20,30],[40,4,140,44],'above',12))
  self.assertTrue(relation_fits([80,100,20,30],[40,48,140,88],'above',12))
 def test_every_side_obeys_its_selected_gap(self):
  box=[100,100,20,30]
  for relation,bounds in [('below',[80,142,140,170]),('left',[40,95,88,145]),('right',[132,95,180,145])]:self.assertTrue(relation_fits(box,bounds,relation,12))
  self.assertFalse(relation_fits(box,[90,100,120,140],'right',12))
if __name__=='__main__':unittest.main()
