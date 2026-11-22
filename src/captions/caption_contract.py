"""One JSON Schema shared by prompt, decoding and runtime validation."""
import math
from jsonschema import Draft202012Validator
from cinematic import need

def obj(properties):
 return dict(type='object',properties=properties,required=list(properties),additionalProperties=False)
def enum(*values):return {'enum':list(values)}
def number(lo,hi,integer=False):return dict(type='integer' if integer else 'number',minimum=lo,maximum=hi)
def pair(lo,hi):return dict(type='array',items=number(lo,hi),minItems=2,maxItems=2)
def schema(context):
 n=context['frames']
 key=obj(dict(frame=number(0,n-1,True),opacity=number(0,1),scale=number(.8,1.2),dx=number(-20,20),dy=number(-20,20),ease=enum('linear','smoothstep')))
 caption=obj(dict(text=dict(type='string',minLength=1,maxLength=60),font=enum('bold','serif'),font_px=number(24,36,True),color=dict(type='string',pattern='^#[0-9A-Fa-f]{6}$'),anchor=enum('screen','object'),track_id=enum(None,context['available_track']),center=pair(.08,.92),relation=enum('none','above','below','left','right'),gap_px=number(8,48,True),start_frame=number(0,n-1,True),end_frame=number(1,n,True),mask=enum('none','tracked_object'),keyframes=dict(type='array',items=key,minItems=2,maxItems=6)))
 return obj(dict(schema_version=enum('eme.cinematic.v2'),project_id=enum(context['project_id']),decision=enum('edit','requires_tool'),caption={'anyOf':[caption,{'type':'null'}]},reason=dict(type='string',maxLength=180)))
def parse(raw):
 import json
 def unique(pairs):
  d={}
  for k,v in pairs:
   if k in d:raise ValueError('duplicate JSON key: '+k)
   d[k]=v
  return d
 def bad(x):raise ValueError('Nonfinite JSON number: '+x)
 return json.loads(raw,object_pairs_hook=unique,parse_constant=bad)
def validate(plan,context):
 Draft202012Validator(schema(context)).validate(plan)
 if plan['decision']=='requires_tool':need(plan['caption'] is None,'requires_tool must have null caption');return
 c=plan['caption'];need(c is not None,'edit requires caption');need(1<=len(c['text'].split())<=6,'title must contain 1 to 6 words')
 need(c['track_id']==(context['available_track'] if c['anchor']=='object' else None),'track binding')
 need((c['relation']=='none')==(c['anchor']=='screen'),'screen requires none relation; object requires a spatial relation')
 need(c['mask']=='none' or context.get('mask_available',False),'mask unavailable')
 a,b=context['approved_interval'];need(a<=c['start_frame']<c['end_frame']<=b,'cue outside approved interval')
 last=-1
 for k in c['keyframes']:
  need(last<k['frame']<c['end_frame']-c['start_frame'],'relative keyframe timing');last=k['frame']
 need(c['keyframes'][0]['frame']==0,'first keyframe must be 0')
