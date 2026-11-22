import sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/captions'))
from relational import relation_center
from caption_contract import parse,validate
class Tests(unittest.TestCase):
 def test_relations_follow_edges_at_different_sizes(self):
  for b in [[100,180,50,90],[20,300,160,30]]:
   for size in [(80,30),(120,60)]:
    x,y,w,h=b;tw,th=size;g=12
    above=relation_center(b,size,'above',g);below=relation_center(b,size,'below',g)
    left=relation_center(b,size,'left',g);right=relation_center(b,size,'right',g)
    self.assertEqual(above[1]+th/2,y-g);self.assertEqual(below[1]-th/2,y+h+g)
    self.assertEqual(left[0]+tw/2,x-g);self.assertEqual(right[0]-tw/2,x+w+g)
 def test_no_unknown_relation_fallback(self):
  with self.assertRaises(ValueError):relation_center([0,0,10,10],(20,10),'guess',5)
 def test_duplicate_keys_and_nonfinite_are_invalid(self):
  for s in ['{"x":1,"x":2}','{"x":NaN}']:
   with self.assertRaises(ValueError):parse(s)
 def test_no_prose_stripping(self):
  with self.assertRaises(ValueError):parse('Here is your edit: {"x":1}')
 def test_requires_tool_does_not_execute_caption(self):
  ctx=dict(frames=100,project_id='p',available_track='t')
  p=dict(schema_version='eme.cinematic.v2',project_id='p',decision='requires_tool',caption=None,reason='No room')
  validate(p,ctx)
if __name__=='__main__':unittest.main()
