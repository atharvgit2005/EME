"""Caption protocol safety and actual compositor invariants, independent of model scores."""
import unittest,sys,copy,tempfile,json
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'src/captions'))
from engine import validate,DEFAULT,flat_plate
class Captions(unittest.TestCase):
 def setUp(self):
  self.project={'id':'x','capabilities':{'extrusion':True,'person_matte':True},'cues':[{'id':'c-29','kind':'title','text':'A new perspective','protected':False}]}
  self.plan={'schema_version':'eme.caption-plan.v1','project_id':'x','decision':'edit','operations':[{'op':'style_cue','cue_id':'c-29','style':copy.deepcopy(DEFAULT)}],'reason':'Requested styling.'}
 def bad(self):
  with self.assertRaises(ValueError):validate(self.project,self.plan)
 def test_sparse_ids_are_references_not_indexes(self):self.assertTrue(validate(self.project,self.plan))
 def test_duplicate_operation_rejected(self):self.plan['operations']*=2;self.bad()
 def test_protected_cue(self):self.project['cues'][0]['protected']=True;self.bad()
 def test_wrong_project_binding(self):self.plan['project_id']='y';self.bad()
 def test_no_silent_timing_or_copy_edit(self):self.plan['operations'][0]['text']='invented';self.bad()
 def test_incomplete_styles_rejected(self):del self.plan['operations'][0]['style']['depth'];self.bad()
 def test_nonfinite_numbers(self):self.plan['operations'][0]['style']['size_px']=float('nan');self.bad()
 def test_no_fake_geometry(self):self.plan['operations'][0]['style']['depth']=.1;self.bad()
 def test_actual_extrusion_requires_capability(self):
  self.plan['operations'][0]['style'].update(family='extruded',depth=.08);self.project['capabilities']['extrusion']=False;self.bad()
 def test_no_occluded_speech(self):
  self.project['cues'][0]['kind']='speech';self.plan['operations'][0]['style']['family']='behind_subject';self.bad()
 def test_no_guessed_matte(self):
  self.project['capabilities']['person_matte']=False;self.plan['operations'][0]['style']['family']='behind_subject';self.bad()
 def test_emphasis_indexes_words(self):self.plan['operations'][0]['style']['emphasis']=[3];self.bad()
 def test_noop_has_no_operations(self):self.plan['decision']='preserve';self.bad()
if __name__=='__main__':unittest.main()
