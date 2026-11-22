"""Explicit screen regions and object relations: eme.cinematic.v3."""
from copy import deepcopy
from jsonschema import Draft202012Validator
from caption_decoding import schema as previous_schema
from caption_contract import parse
from cinematic import need

def schema(context):
 s=deepcopy(previous_schema(context));s['properties']['schema_version']={'type':'string','enum':['eme.cinematic.v3']}
 c=s['properties']['caption']['anyOf'][0];c['properties'].pop('center');c['properties']['screen_region']={'anyOf':[{'type':'null'},{'type':'string','enum':['upper','middle','lower']}]};c['required']=list(c['properties'])
 return s

def validate(plan,context):
 Draft202012Validator(schema(context)).validate(plan)
 if plan['decision']=='requires_tool':need(plan['caption'] is None,'requires_tool caption must be null');return
 c=plan['caption'];need(c is not None,'edit needs caption');need(1<=len(c['text'].split())<=6,'title word count')
 need(c['track_id']==(context['available_track'] if c['anchor']=='object' else None),'track binding')
 need((c['relation']=='none')==(c['anchor']=='screen'),'anchor relation mismatch')
 need((c['screen_region'] is not None)==(c['anchor']=='screen'),'screen region mismatch')
 need(c['mask']=='none' or context.get('mask_available',False),'mask unavailable')
 a,b=context['approved_interval'];need(a<=c['start_frame']<c['end_frame']<=b,'cue timing')
 last=-1
 for k in c['keyframes']:
  need(last<k['frame']<c['end_frame']-c['start_frame'],'relative keyframe timing');last=k['frame']
 need(c['keyframes'][0]['frame']==0,'first keyframe')

def screen_center(width,height,region):
 need(region in ['upper','middle','lower'],'screen region')
 return width/2,height*((['upper','middle','lower'].index(region)+.5)/3)
