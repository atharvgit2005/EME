import unittest,sys,json,copy
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/captions'))
from planner_flow import plan_with_tools
class Tests(unittest.TestCase):
 def test_repair_is_generated_by_model_without_echoing_invalid_draft(self):
  ctx=dict(project_id='unit',width=270,height=480,frames=20,fps=20,approved_interval=[0,20],available_track='t')
  track=dict(records=[dict(frame=i,observed=True,bbox=[90,180,50,200]) for i in range(20)])
  c=dict(text='Open Sky',font='bold',font_px=26,color='#ffffff',anchor='object',track_id='t',screen_region=None,relation='right',gap_px=12,start_frame=0,end_frame=20,mask='none',keyframes=[dict(frame=f,opacity=1,scale=1,dx=0,dy=0,ease='linear') for f in [0,2]])
  bad=dict(schema_version='eme.cinematic.v3',project_id='unit',decision='edit',caption=c,reason='');good=copy.deepcopy(bad);good['caption']['relation']='above';calls=[];raws=[json.dumps(bad),json.dumps(good)]
  def infer(messages,schema):calls.append(messages);return raws[len(calls)-1]
  fonts=Path(__file__).resolve().parents[3]/'motion-graphics/assets/fonts/files'
  result=plan_with_tools('Object label throughout the approved interval',ctx,track,fonts,infer,'object')
  self.assertTrue(result['accepted']);self.assertEqual(result['plan'],good);self.assertEqual(len(calls),2)
  self.assertFalse(any(m['role']=='assistant' for m in calls[1]));self.assertIn('feasible_scalar_options',calls[1][-1]['content']);self.assertEqual(result['attempts'][1]['response'],raws[1])
if __name__=='__main__':unittest.main()
