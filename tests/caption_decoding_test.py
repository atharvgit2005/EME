import unittest,sys,json
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/captions'))
from caption_contract import validate
from caption_decoding import schema
from lmformatenforcer import JsonSchemaParser
class Tests(unittest.TestCase):
 def test_both_null_and_measured_track_complete_without_decoder_exception(self):
  ctx=dict(project_id='unit',frames=80,available_track='observed-1',approved_interval=[5,75])
  for anchor,track,relation in [('screen',None,'none'),('object','observed-1','above')]:
   c=dict(text='Open Sky',font='bold',font_px=26,color='#ffffff',anchor=anchor,track_id=track,center=[.5,.2],relation=relation,gap_px=12,start_frame=5,end_frame=75,mask='none',keyframes=[dict(frame=f,opacity=o,scale=1,dx=0,dy=0,ease='smoothstep') for f,o in [(0,0),(8,1)]])
   p=dict(schema_version='eme.cinematic.v2',project_id='unit',decision='edit',caption=c,reason='')
   validate(p,ctx);parser=JsonSchemaParser(schema(ctx))
   for ch in json.dumps(p):
    self.assertIn(ch,parser.get_allowed_characters());parser=parser.add_character(ch)
   self.assertTrue(parser.can_end())
 def test_decoding_schema_does_not_force_requested_style_or_relation(self):
  ctx=dict(project_id='unit',frames=80,available_track='observed-1')
  props=schema(ctx)['properties']['caption']['anyOf'][0]['properties']
  self.assertEqual(set(props['anchor']['enum']),{'screen','object'})
  self.assertEqual(set(props['relation']['enum']),{'none','above','below','left','right'})
if __name__=='__main__':unittest.main()
