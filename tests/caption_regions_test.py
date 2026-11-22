import unittest,sys,json
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/captions'))
from caption_regions import schema,validate,screen_center
from lmformatenforcer import JsonSchemaParser
class Tests(unittest.TestCase):
 def test_regions_are_centred_inside_each_third(self):
  self.assertEqual([screen_center(270,480,r) for r in ['upper','middle','lower']],[(135,80),(135,240),(135,400)])
 def test_all_regions_and_object_sides_remain_model_choices(self):
  ctx=dict(project_id='unit',frames=80,available_track='t',approved_interval=[5,75])
  for anchor,region,relation in [('screen','upper','none'),('screen','middle','none'),('screen','lower','none'),('object',None,'above'),('object',None,'below'),('object',None,'left'),('object',None,'right')]:
   c=dict(text='Open Sky',font='bold',font_px=26,color='#ffffff',anchor=anchor,track_id='t' if anchor=='object' else None,screen_region=region,relation=relation,gap_px=12,start_frame=5,end_frame=75,mask='none',keyframes=[dict(frame=f,opacity=o,scale=1,dx=0,dy=0,ease='smoothstep') for f,o in [(0,0),(8,1)]])
   p=dict(schema_version='eme.cinematic.v3',project_id='unit',decision='edit',caption=c,reason='')
   validate(p,ctx);parser=JsonSchemaParser(schema(ctx))
   for ch in json.dumps(p):
    self.assertIn(ch,parser.get_allowed_characters());parser=parser.add_character(ch)
   self.assertTrue(parser.can_end())
if __name__=='__main__':unittest.main()
