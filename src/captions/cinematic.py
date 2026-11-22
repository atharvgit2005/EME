"""Development v4: model-authored titles, keyed motion, readable object labels.
Object boxes are measured independently of caption plans. They are not masks or
planar perspective solutions. Uncertain measurements hide the label.
"""
from pathlib import Path
import json,hashlib,re,subprocess,math
import cv2,numpy as np
from PIL import Image,ImageDraw,ImageFont

def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def need(x,msg):
 if not x:raise ValueError(msg)

def occlude_caption(layer,mask):
 """Composite text behind an observed foreground mask, preserving RGB."""
 a=np.asarray(layer).copy();need(mask.shape==a.shape[:2],'mask geometry')
 need(mask.dtype==np.uint8,'mask dtype')
 a[:,:,3]=np.round(a[:,:,3].astype(np.float32)*(1-mask.astype(np.float32)/255)).astype(np.uint8)
 return Image.fromarray(a)

def measure_object(source,box,reference_frame,track_id):
 cap=cv2.VideoCapture(str(source));frames=[]
 while True:
  ok,b=cap.read()
  if not ok:break
  frames.append(b)
 fps=cap.get(cv2.CAP_PROP_FPS);cap.release();h,w=frames[0].shape[:2]
 records=[dict(frame=i,observed=False,bbox=None,reason='not_measured') for i in range(len(frames))]
 x,y,bw,bh=map(int,box);ref=frames[reference_frame][y:y+bh,x:x+bw];need(ref.size>0,'reference box')
 refgray=cv2.cvtColor(cv2.resize(ref,(64,64)),cv2.COLOR_BGR2GRAY)
 for direction in [-1,1]:
  tracker=cv2.TrackerCSRT_create();tracker.init(frames[reference_frame],tuple(map(int,box)))
  previous=refgray
  for i in range(reference_frame,len(frames) if direction==1 else -1,direction):
   ok,b=tracker.update(frames[i]);x,y,bw,bh=map(int,b)
   left,top,right,bottom=max(0,x),max(0,y),min(w,x+bw),min(h,y+bh)
   visible=max(0,right-left)*max(0,bottom-top)/max(1,bw*bh)
   inbounds=ok and bw>8 and bh>8 and visible>=.35
   score=-1.
   if inbounds:
    patch=cv2.cvtColor(cv2.resize(frames[i][top:bottom,left:right],(64,64)),cv2.COLOR_BGR2GRAY)
    score=float(cv2.matchTemplate(patch,previous,cv2.TM_CCOEFF_NORMED)[0,0])
   # Photometric correlation changes with legitimate page turns and pose.
   # Keep it as a review diagnostic, not a calibrated object-confidence score.
   good=inbounds and math.isfinite(score)
   records[i]=dict(frame=i,observed=good,bbox=list(b) if good else None,visible_fraction=visible,appearance_correlation=score,reason=None if good else 'lost_or_out_of_frame')
   if not good:
    # No tracking through lost evidence; no stale box or identity switch.
    break
   previous=patch
 return dict(schema_version='eme.object-track.v1',id=track_id,source_sha256=sha(source),width=w,height=h,frames=len(frames),fps=fps,reference_frame=reference_frame,reference_bbox=list(box),method='CSRT with explicit loss/bounds handling; appearance logged only; manual initialization; cumulative drift requires visual review',records=records)

def validate(plan,context):
 need(set(plan)=={'schema_version','project_id','decision','caption','reason'},'plan fields')
 need(plan['schema_version']=='eme.cinematic.v1' and plan['project_id']==context['project_id'],'project binding')
 need(plan['decision'] in ['edit','requires_tool'],'decision')
 if plan['decision']=='requires_tool':need(plan['caption'] is None,'requires_tool caption');return
 c=plan['caption'];need(isinstance(c,dict) and set(c)=={'text','font','font_px','color','anchor','track_id','center','offset','start_frame','end_frame','mask','keyframes'},'caption fields')
 need(isinstance(c['text'],str) and 1<=len(c['text'].split())<=6,'title length')
 need(c['font'] in ['bold','serif'] and type(c['font_px'])==int and 24<=c['font_px']<=42,'font')
 need(bool(re.fullmatch('#[0-9a-fA-F]{6}',c['color'])),'color')
 need(c['anchor'] in ['screen','object'],'anchor')
 need(c['track_id']==(context['available_track'] if c['anchor']=='object' else None),'track binding')
 def numbers(a,n,lo,hi):return isinstance(a,list) and len(a)==n and all(type(x) in [int,float] and math.isfinite(x) and lo<=x<=hi for x in a)
 need(numbers(c['center'],2,.08,.92) and numbers(c['offset'],2,-240,240),'placement')
 a,b=context['approved_interval'];need(type(c['start_frame'])==type(c['end_frame'])==int and a<=c['start_frame']<c['end_frame']<=b,'cue timing')
 need(c['mask']=='none' or (c['mask']=='tracked_object' and context.get('mask_available')),'mask unavailable')
 ks=c['keyframes'];need(isinstance(ks,list) and len(ks)>=2,'keyframes')
 last=-1
 for k in ks:
  need(set(k)=={'frame','opacity','scale','dx','dy','ease'},'keyframe fields')
  need(type(k['frame'])==int and last<k['frame']<c['end_frame']-c['start_frame'],'keyframe times');last=k['frame']
  for key,lo,hi in [('opacity',0,1),('scale',.8,1.2),('dx',-30,30),('dy',-30,30)]:need(numbers([k[key]],1,lo,hi),key)
  need(k['ease'] in ['linear','smoothstep'],'easing')
 need(ks[0]['frame']==0,'first keyframe')

def interpolate(keys,frame):
 if frame>=keys[-1]['frame']:return keys[-1]
 a,b=next((a,b) for a,b in zip(keys,keys[1:]) if a['frame']<=frame<b['frame'])
 t=(frame-a['frame'])/(b['frame']-a['frame'])
 if b['ease']=='smoothstep':t=t*t*(3-2*t)
 return {k:a[k]+(b[k]-a[k])*t for k in ['opacity','scale','dx','dy']}

def render(source,track,plan,context,output,fonts):
 validate(plan,context);need(plan['decision']=='edit','no edit to render');c=plan['caption'];output=Path(output);output.mkdir(parents=True,exist_ok=False)
 cap=cv2.VideoCapture(str(source));w=int(cap.get(3));h=int(cap.get(4));n=int(cap.get(7));fps=cap.get(5)
 need((w,h,n)==(context['width'],context['height'],context['frames']),'source dimensions')
 need(abs(fps-context['fps'])<1e-5,'source fps')
 if context.get('source_sha256'):need(sha(source)==context['source_sha256'],'source changed')
 if c['anchor']=='object' or c['mask']=='tracked_object':need(track['source_sha256']==sha(source) and track['id']==context['available_track'] and len(track['records'])==n,'track/source binding')
 font=ImageFont.truetype(str(Path(fonts)/('ArchivoBlack-Regular.ttf' if c['font']=='bold' else 'InstrumentSerif-Regular.ttf')),c['font_px'])
 # Wrap, never squeeze or shrink the model-selected font to a tracked box.
 lines=[];line=''
 for word in c['text'].split():
  need(font.getlength(word)<=w-32,'word too wide at readable size')
  trial=(line+' '+word).strip()
  if font.getlength(trial)>w-32:lines.append(line);line=word
  else:line=trial
 if line:lines.append(line)
 need(len(lines)<=3,'too many title lines')
 text='\n'.join(lines);bbox=ImageDraw.Draw(Image.new('RGB',(1,1))).multiline_textbbox((0,0),text,font=font,spacing=4)
 channels=[int(c['color'][i:i+2],16)/255 for i in [1,3,5]]
 luminance=sum(v*k for v,k in zip(channels,[.2126,.7152,.0722]))
 backing=(8,12,16,245) if luminance>.5 else (250,248,243,245)
 stroke='#080c10' if luminance>.5 else '#faf8f3'
 plate=Image.new('RGBA',(bbox[2]-bbox[0]+24,bbox[3]-bbox[1]+20));d=ImageDraw.Draw(plate);d.rounded_rectangle((0,0,plate.width-1,plate.height-1),radius=8,fill=backing);d.multiline_text((12-bbox[0],10-bbox[1]),text,font=font,fill=c['color'],spacing=4,align='center',stroke_width=1,stroke_fill=stroke)
 encoder=subprocess.Popen(['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{w}x{h}','-r',str(fps),'-i','-','-i',str(source),'-map','0:v:0','-map','1:a?','-c:v','libx264','-crf','18','-pix_fmt','yuv420p','-c:a','copy',str(output/'render.mp4')],stdin=subprocess.PIPE)
 records=[]
 try:
  for i in range(n):
   ok,b=cap.read();need(ok,'source decode');im=Image.fromarray(cv2.cvtColor(b,cv2.COLOR_BGR2RGB)).convert('RGBA');active=False;hidden=None;clamped=False;visibility=1.;caption_bbox=None;object_bbox=None
   if c['start_frame']<=i<c['end_frame']:
    k=interpolate(c['keyframes'],i-c['start_frame']);x,y=c['center'][0]*w,c['center'][1]*h
    if c['anchor']=='object':
     r=track['records'][i]
     if not r['observed']:hidden='tracking_lost'
     else:
      object_bbox=r['bbox'];bx,by,bw,bh=object_bbox;x=bx+bw/2+c['offset'][0];y=by+bh/2+c['offset'][1]
    if hidden is None:
     p=plate.resize((round(plate.width*k['scale']),round(plate.height*k['scale'])),Image.Resampling.LANCZOS)
     need(p.width<=w-8 and p.height<=h-8,'animated title too large')
     p.putalpha(p.getchannel('A').point(lambda v:round(v*k['opacity'])))
     raw=(round(x+k['dx']-p.width/2),round(y+k['dy']-p.height/2));pos=(max(4,min(w-p.width-4,raw[0])),max(4,min(h-p.height-4,raw[1])));clamped=pos!=raw
     layer=Image.new('RGBA',(w,h));layer.alpha_composite(p,pos);caption_bbox=[pos[0],pos[1],pos[0]+p.width,pos[1]+p.height]
     if c['mask']=='tracked_object':
      r=track['records'][i]
      if not r.get('observed') or not r.get('mask_path'):hidden='foreground_mask_unavailable'
      else:
       need(sha(r['mask_path'])==r['mask_sha256'],'mask changed');before_alpha=np.asarray(layer.getchannel('A')).sum();layer=occlude_caption(layer,cv2.imread(r['mask_path'],0));visibility=float(np.asarray(layer.getchannel('A')).sum())/max(1,float(before_alpha)) if before_alpha else 1.
     if hidden is None:im=Image.alpha_composite(im,layer);active=True
   encoder.stdin.write(np.asarray(im.convert('RGB')).tobytes());records.append(dict(frame=i,active=active,hidden=hidden,edge_adjusted=clamped,occlusion_visible_fraction=visibility,caption_bbox=caption_bbox,object_bbox=object_bbox))
   if i%30==0:im.convert('RGB').save(output/f'{i:04}.jpg')
  encoder.stdin.close();need(encoder.wait(timeout=60)==0,'encode')
 except BaseException:
  encoder.kill();encoder.wait();raise
 finally:cap.release()
 pts=json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams','v','-show_frames','-show_entries','frame=best_effort_timestamp_time','-of','json',str(output/'render.mp4')]))['frames']
 need(len(pts)==n and max(abs(float(t['best_effort_timestamp_time'])-i/fps) for i,t in enumerate(pts))<1e-5,'output timing')
 subprocess.run(['ffmpeg','-v','error','-i',str(output/'render.mp4'),'-f','null','-'],check=True)
 (output/'frames.json').write_text(json.dumps(records));(output/'plan.json').write_text(json.dumps(plan,indent=2))
 object_rows=[r for r in records if r['active'] and r['object_bbox'] and r['caption_bbox']]
 above_fraction=sum(r['caption_bbox'][3]<=r['object_bbox'][1]+3 for r in object_rows)/len(object_rows) if object_rows else None
 return dict(frames=n,render_sha256=sha(output/'render.mp4'),hidden_frames=sum(r['hidden'] is not None for r in records),edge_adjusted_frames=sum(r['edge_adjusted'] for r in records),low_visibility_frames=sum(r['active'] and r['occlusion_visible_fraction']<.6 for r in records),minimum_animated_font_px=c['font_px']*min(k['scale'] for k in c['keyframes']),above_measured_object_fraction=above_fraction,visual_review='pending')
