"""Model-owned caption generation with measured tool feedback.
The inference callback generates every complete plan. This module never edits it.
Failed drafts are not echoed as assistant examples on regeneration, avoiding copying
an invalid plan. Returned fit options are measurements, not executable plans.
"""
import json
from planner_request import build_messages
from caption_regions import schema,parse
from planner_feedback import execution_diagnostics
from layout_tools import measured_style_options

def plan_with_tools(brief,context,track,fonts,infer,requested_anchor,requested_region=None,max_repairs=2,require_full_interval=True):
 attempts=[];feedback=None
 for i in range(max_repairs+1):
  messages=build_messages(brief,context)
  if feedback is not None:
   messages.append(dict(role='user',content='MEASURED TOOL FEEDBACK:\n'+json.dumps(feedback)+'\nGenerate your COMPLETE JSON again from the original request. Select a computed feasible option when available. Animate opacity only for this repair so its measured size remains readable. Do not switch the requested anchor or shorten the cue. No previous assistant draft is provided for copying.'))
  raw=infer(messages,schema(context));check=execution_diagnostics(raw,context,track,fonts,requested_anchor,requested_region,require_full_interval)
  attempts.append(dict(attempt=i,messages=messages,response=raw,diagnostics=check))
  if not check['errors']:return dict(accepted=True,plan=parse(raw),attempts=attempts)
  feedback=dict(errors=check['errors'],minimum_readable_font_px=22,required_anchor=requested_anchor,required_interval=context['approved_interval'])
  try:
   candidate=parse(raw)
   if candidate.get('decision')=='edit' and requested_anchor=='object':feedback.update(measured_text=candidate['caption']['text'],feasible_scalar_options=measured_style_options(candidate,context,track,fonts))
  except (ValueError,KeyError,TypeError):pass
 return dict(accepted=False,plan=None,attempts=attempts)
