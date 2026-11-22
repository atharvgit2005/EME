"""Bounded tool feedback. No replacement caption, title or reference answer."""
from caption_regions import parse,validate

def diagnostics(raw,context,requested_anchor=None,requested_region=None,requested_relation=None):
 errors=[];plan=None
 try:plan=parse(raw);validate(plan,context)
 except Exception as e:errors.append(str(e).split('\n\n')[0])
 if isinstance(plan,dict) and plan.get('decision')=='edit' and isinstance(plan.get('caption'),dict):
  c=plan['caption']
  for field,wanted in [('anchor',requested_anchor),('screen_region',requested_region),('relation',requested_relation)]:
   if wanted is not None and c.get(field)!=wanted:errors.append(f'The user request requires {field}={wanted}; your plan selected {c.get(field)!r}.')
 return errors

def repair_messages(messages,raw,errors):
 return messages+[dict(role='assistant',content=raw),dict(role='user',content='The editing tool rejected this plan:\n'+'\n'.join(errors)+'\nRegenerate the COMPLETE JSON plan from the original brief and measured context. Keep all dependent fields consistent: screen anchor uses null track_id, none relation and a screen_region; object anchor uses the measured track_id, a spatial relation and null screen_region. Choose according to the user request. Do not explain outside the JSON. Generate the wording and animation yourself; no reference plan is supplied.')]

def render_diagnostics(plan,frame_records):
 """Expose real visibility failures; a placement-only score can miss blank edits."""
 c=plan['caption'];hold=c['start_frame']+c['keyframes'][-1]['frame']
 rows=[r for r in frame_records if hold<=r['frame']<c['end_frame']]
 no_room=sum(r.get('hidden')=='placement_out_of_bounds' for r in rows)
 lost=sum(r.get('hidden')=='tracking_lost' for r in rows)
 errors=[]
 if no_room:errors.append(f'The rendered title disappears on {no_room} holding frames because its chosen text size and gap cannot fit the requested relation. Regenerate a layout that fits; do not change the requested anchor or substitute a reference title.')
 return {'layout_errors':errors,'holding_frames':len(rows),'no_space_frames':no_room,'tracking_lost_frames':lost,'tracking_note':'Missing measured tracks require a perception fix; changing caption JSON cannot restore them.' if lost else None}


def execution_diagnostics(raw,context,track,fonts,requested_anchor=None,requested_region=None,require_full_interval=False):
 """Shared model feedback for semantic correctness, readability and exact fit.
 Callers must regenerate with their model; this function never repairs a plan.
 """
 from caption_layout import preflight
 errors=diagnostics(raw,context,requested_anchor,requested_region);layout=None
 if not errors:
  plan=parse(raw)
  if plan['decision']!='edit':return {'errors':['No executable edit: '+plan['reason']],'layout':None}
  c=plan['caption']
  if require_full_interval and [c['start_frame'],c['end_frame']]!=context['approved_interval']:
   errors.append(f"Use the entire requested interval {context['approved_interval']}; do not shorten it to evade fitting errors.")
  if c['keyframes'][-1]['opacity']<1:errors.append('Holding state must remain fully opaque.')
  if min(k['scale'] for k in c['keyframes'])*c['font_px']<22:errors.append('Minimum animated type size must be at least 22 px on this proxy.')
  layout=preflight(plan,context,track,fonts);errors+=layout['errors']
 return {'errors':errors,'layout':layout}
