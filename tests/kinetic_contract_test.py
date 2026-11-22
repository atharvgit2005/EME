import unittest,copy,json,sys
from pathlib import Path
R=Path(__file__).resolve().parents[2];sys.path.insert(0,str(R/'EME/src/captions'));from kinetic import validate,prepare
class Contract(unittest.TestCase):
 def setUp(self):
  r=json.loads((R/'research/eme-caption-v25/data/train-cases.draft.json').read_text())[0];self.p=copy.deepcopy(r['project']);self.plan=copy.deepcopy(r['reference'])
 def test_valid_authoritative_copy(self):self.assertTrue(validate(self.p,self.plan))
 def test_duplicate_edit_rejected(self):
  self.plan['operations']*=2
  with self.assertRaises(ValueError):validate(self.p,self.plan)
 def test_protected_edit_rejected(self):
  self.p['cues'][0]['protected']=True
  with self.assertRaises(ValueError):validate(self.p,self.plan)
 def test_text_and_timestamp_injection_rejected(self):
  for k,v in [('text','Invented speech'),('start_frame',0),('delete',True)]:
   q=copy.deepcopy(self.plan);q['operations'][0][k]=v
   with self.assertRaises(ValueError):validate(self.p,q)
 def test_phrase_speech_is_not_word_alignment(self):
  self.p['cues'][0]['kind']='speech';self.plan['operations'][0]['design']['stagger_frames']=2
  with self.assertRaises(ValueError):validate(self.p,self.plan)
 def test_missing_mask_is_not_invented(self):
  self.p['matte']=None;self.p['capabilities']['person_matte']=False;self.plan['operations'][0]['design']['occlusion']=True
  with self.assertRaises(ValueError):validate(self.p,self.plan)
 def test_nonfinite_geometry_rejected(self):
  self.plan['operations'][0]['design']['center'][0]=float('nan')
  with self.assertRaises(ValueError):validate(self.p,self.plan)
 def test_no_arbitrary_reason_length_limit(self):
  self.plan['reason']='Preserve source copy. '*40;self.assertTrue(validate(self.p,self.plan))
if __name__=='__main__':unittest.main()
