import unittest,sys,copy,tempfile,json
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'src/captions'))
from caption_layout import preflight,position
from fitted_caption import render
from object_recovery import appearance,candidates
import numpy as np,cv2
ROOT=Path(__file__).resolve().parents[2]
FONTS=ROOT.parent/'motion-graphics/assets/fonts/files'
class Tests(unittest.TestCase):
 def case(self):
  c=dict(text='Open Sky',font='bold',font_px=26,color='#ffffff',anchor='object',track_id='t',screen_region=None,relation='above',gap_px=12,start_frame=0,end_frame=20,mask='none',keyframes=[dict(frame=f,opacity=1,scale=1,dx=0,dy=0,ease='linear') for f in [0,2]])
  return dict(schema_version='eme.cinematic.v3',project_id='test',decision='edit',caption=c,reason=''),dict(project_id='test',width=270,height=480,frames=20,fps=20,approved_interval=[0,20],available_track='t'),dict(records=[dict(observed=True,bbox=[90,180,50,200]) for _ in range(20)])
 def test_late_no_room_is_detected_without_mutation(self):
  p,c,t=self.case();old=copy.deepcopy(p);t['records'][18]['bbox']=[90,12,50,200]
  d=preflight(p,c,t,FONTS);self.assertFalse(d['ok']);self.assertEqual(d['no_space_frames'],[18]);self.assertEqual(p,old)
 def test_invalid_layout_creates_no_video(self):
  p,c,t=self.case();t['records'][18]['bbox']=[90,12,50,200]
  with tempfile.TemporaryDirectory() as tmp:
   output=Path(tmp)/'render'
   with self.assertRaises(ValueError):render('source-not-needed',t,p,c,output,FONTS)
   self.assertFalse(output.exists())
 def test_all_relations_and_screen_regions(self):
  p,c,t=self.case();t['records']=[dict(observed=True,bbox=[125,220,20,20]) for _ in range(20)]
  p['caption']['text']='Sky';p['caption']['gap_px']=8
  for side in ['above','below','left','right']:
   p['caption']['relation']=side;self.assertTrue(preflight(p,c,t,FONTS)['ok'],side)
  p['caption'].update(anchor='screen',track_id=None,relation='none')
  for region in ['upper','middle','lower']:
   p['caption']['screen_region']=region;self.assertTrue(preflight(p,c,t,FONTS)['ok'])
 def test_missing_track_is_distinct_from_no_space(self):
  p,c,t=self.case();t['records'][8]=dict(observed=False,bbox=None)
  d=preflight(p,c,t,FONTS);self.assertTrue(d['ok']);self.assertEqual(d['tracking_lost_frames'],1)
 def test_recovery_rejects_lookalikes_and_blank_frames(self):
  frame=np.zeros((120,180,3),np.uint8);frame[:]=[30,100,30];frame[40:70,40:60]=[210,50,30]
  mask=np.zeros((120,180),np.uint8);mask[40:70,40:60]=255;model=appearance(frame,mask)
  self.assertTrue(candidates(frame,model)[0]);frame[40:70,110:130]=[210,50,30]
  self.assertEqual(candidates(frame,model)[1],'ambiguous_appearance');frame[:]=[30,100,30];self.assertFalse(candidates(frame,model)[0])
if __name__=='__main__':unittest.main()
