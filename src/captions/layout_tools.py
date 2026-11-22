"""Measured counterfactual layout tool: returns fit counts, never replacement edits."""
from copy import deepcopy
from caption_layout import preflight

def fit_table(plan,context,track,fonts):
 if plan['decision']!='edit':return {'error':'No candidate caption to measure'}
 c=plan['caption'];table=[]
 for relation in (['above','below','left','right'] if c['anchor']=='object' else ['upper','middle','lower']):
  trial=deepcopy(plan)
  trial['caption']['relation' if c['anchor']=='object' else 'screen_region']=relation
  measured=preflight(trial,context,track,fonts)
  table.append(dict(placement=relation,invalid_frame_count=len(measured.get('no_space_frames',[])),measurement_errors=measured['errors'],fits_entire_observed_cue=measured['ok']))
 return dict(candidate_text=c['text'],candidate_font_px=c['font_px'],minimum_scale_for_22px_readability=round(22/c['font_px'],4),placements=table,note='These are measurements of your unchanged candidate text, font, gap and animation. Choose a fitting placement and regenerate your own complete JSON. No proposed replacement plan or title is provided.')

def measured_style_options(plan,context,track,fonts):
 """Return feasible scalar settings for the model's OWN wording, never an edit.
 All options are evaluated across the entire requested cue, not sampled frames.
 """
 if plan['decision']!='edit':return []
 choices=[]
 for font in [24,26,28,30,32,36]:
  for gap in [8,12,16,24]:
   for side in ['above','below','left','right']:
    trial=deepcopy(plan);c=trial['caption'];c.update(font_px=font,gap_px=gap,anchor='object',track_id=context['available_track'],screen_region=None,relation=side,start_frame=context['approved_interval'][0],end_frame=context['approved_interval'][1])
    for k in c['keyframes']:k.update(scale=1,dx=0,dy=0)
    result=preflight(trial,context,track,fonts)
    if result['ok']:choices.append(dict(font_px=font,gap_px=gap,relation=side,scale=1,dx=0,dy=0,plate_size=result['plate_size'],invalid_observed_frames=0))
 # Offer varied dimensions/sides; don't send a complete proposed plan.
 return [v for i,v in enumerate(choices) if i==0 or v['font_px']!=choices[i-1]['font_px'] or v['relation']!=choices[i-1]['relation']][:12]
