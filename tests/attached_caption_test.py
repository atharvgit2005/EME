import unittest
import sys
import tempfile
import cv2
import numpy as np
from pathlib import Path
from copy import deepcopy

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'src/captions'))
from attached import apply_plan, v2_design
from surface_track import track_flow, project_points, validate_binding


def fixture():
    style = dict(treatment='mixed_stack', font_pair='sans_italic', font_px=25,
        emphasis_word_ids=['title:w1'], color='#eeeeee', accent='#ffe099',
        center=[.43,.27], width=.72, tilt=0, perspective=0, motion='push',
        stagger_frames=2, occlusion=False)
    project = dict(schema_version='eme.caption-project.v3', id='project', frames=90,
        width=270,height=480,fps=30,capabilities={},tracks={},cues=[dict(id='title',
        text='Seek new horizons',kind='title',start_frame=10,end_frame=80,
        protected=False,style=style,attachment={'mode':'screen'})])
    plan = dict(schema_version='eme.caption-plan.v3',project_id='project',decision='edit',
        reason='Change only the requested color.',operations=[dict(op='patch_style',
        cue_id='title',set={'color':'#ffddee'})])
    return project,plan


class AttachedCaptionTest(unittest.TestCase):
    def test_partial_edit_preserves_all_unrequested_state_and_input(self):
        p,q=fixture();original=deepcopy(p);r=apply_plan(p,q)
        self.assertEqual(p,original)
        expected=deepcopy(p);expected['cues'][0]['style']['color']='#ffddee'
        self.assertEqual(r,expected)

    def test_stable_word_ids_and_unknown_word(self):
        p,q=fixture();q['operations'][0]['set']={'emphasis_word_ids':['title:w2']}
        self.assertEqual(v2_design(apply_plan(p,q)['cues'][0])['emphasis'],[2])
        q['operations'][0]['set']={'emphasis_word_ids':['title:w99']}
        with self.assertRaisesRegex(ValueError,'word IDs'):apply_plan(p,q)

    def test_copy_and_timing_cannot_be_patched(self):
        for key in ['text','start_frame','end_frame']:
            p,q=fixture();q['operations'][0]['set']={key:'invented'}
            with self.assertRaisesRegex(ValueError,'style patch fields'):apply_plan(p,q)

    def test_protected_cue_and_duplicate_operation(self):
        p,q=fixture();p['cues'][0]['protected']=True
        with self.assertRaisesRegex(ValueError,'protected'):apply_plan(p,q)
        p,q=fixture();q['operations']*=2
        with self.assertRaisesRegex(ValueError,'duplicate operation'):apply_plan(p,q)

    def test_invalid_combined_state_is_rejected(self):
        p,q=fixture();q['operations'][0]['set']={'perspective':.2}
        with self.assertRaisesRegex(ValueError,'perspective'):apply_plan(p,q)

    def test_missing_track_is_not_screen_motion(self):
        p,q=fixture();q['operations']=[dict(op='set_attachment',cue_id='title',attachment=dict(
            mode='surface',track_id='missing',reference_quad=[[20,20],[150,20],[150,60],[20,60]],lost_policy='reject'))]
        with self.assertRaisesRegex(ValueError,'missing source-bound'):apply_plan(p,q)

    def test_speech_cannot_hide_on_track_loss(self):
        p,q=fixture();p['cues'][0]['kind']='speech';p['cues'][0]['style']['stagger_frames']=0
        p['tracks']['track']={}
        q['operations']=[dict(op='set_attachment',cue_id='title',attachment=dict(
            mode='surface',track_id='track',reference_quad=[[20,20],[150,20],[150,60],[20,60]],lost_policy='hide'))]
        with self.assertRaisesRegex(ValueError,'speech must not disappear'):apply_plan(p,q)

    def test_noop_preserves_existing_protected_caption(self):
        p,q=fixture();p['cues'][0]['protected']=True;q.update(decision='preserve',operations=[])
        self.assertEqual(apply_plan(p,q),p)

    def test_measured_tracking_on_known_motion_and_loss(self):
        # Calibration fixture only: generated texture with known geometry.
        # Never counted as real footage or as a language-model benchmark.
        rng=np.random.default_rng(26)
        ref=rng.integers(20,230,(240,360,3),dtype=np.uint8)
        ref=cv2.GaussianBlur(ref,(5,5),1)
        with tempfile.TemporaryDirectory() as tmp:
            path=Path(tmp)/'calibration.avi'
            writer=cv2.VideoWriter(str(path),cv2.VideoWriter_fourcc(*'MJPG'),25,(360,240))
            expected=[]
            for i in range(18):
                m=np.float64([[1,0,i*.7],[0,1,i*.35],[0,0,1]])
                expected.append(m);writer.write(cv2.warpPerspective(ref,m,(360,240)))
            for _ in range(3):writer.write(np.zeros_like(ref))
            writer.release()
            quad=[[40,35],[310,35],[310,200],[40,200]]
            doc=track_flow(path,quad,0,'calibration')
            validate_binding(doc,path,360,240,21,25)
            for i in range(18):
                row=doc['records'][i];self.assertTrue(row['observed'],row)
                error=np.linalg.norm(project_points(quad,row['homography'])-project_points(quad,expected[i]),axis=1)
                self.assertLess(float(error.max()),1.0)
            self.assertTrue(all(not r['observed'] and r['homography'] is None for r in doc['records'][18:]))
            bad=deepcopy(doc);bad['source_sha256']='changed'
            with self.assertRaisesRegex(ValueError,'source binding'):validate_binding(bad,path,360,240,21,25)
            bad=deepcopy(doc);bad['records'][-1]['homography']=np.eye(3).tolist()
            with self.assertRaisesRegex(ValueError,'Unobserved'):validate_binding(bad,path,360,240,21,25)


if __name__=='__main__':unittest.main()
