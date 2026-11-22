"""Model-selected spatial relations for caption rendering, development v2.
No inferred placement from the brief and no repaired model plans.
"""
from pathlib import Path
import json,subprocess,math
import cv2,numpy as np
from PIL import Image,ImageDraw,ImageFont
from cinematic import sha,need,interpolate,occlude_caption
from caption_regions import validate,screen_center

def relation_center(box,size,relation,gap):
 x,y,w,h=box;tw,th=size
 if relation=='above':return x+w/2,y-gap-th/2
 if relation=='below':return x+w/2,y+h+gap+th/2
 if relation=='left':return x-gap-tw/2,y+h/2
 if relation=='right':return x+w+gap+tw/2,y+h/2
 raise ValueError('Object placement requires an explicit spatial relation')

def relation_fits(box,caption_bbox,relation,gap,tolerance=1):
 x,y,w,h=box;left,top,right,bottom=caption_bbox
 if relation=='above':return bottom<=y-gap+tolerance
 if relation=='below':return top>=y+h+gap-tolerance
 if relation=='left':return right<=x-gap+tolerance
 if relation=='right':return left>=x+w+gap-tolerance
 return False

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
    k=interpolate(c['keyframes'],i-c['start_frame']);x,y=screen_center(w,h,c['screen_region']) if c['anchor']=='screen' else (w/2,h/2)
    if c['anchor']=='object':
     r=track['records'][i]
     if not r['observed']:hidden='tracking_lost'
     else:
      object_bbox=r['bbox']
    if hidden is None:
     p=plate.resize((round(plate.width*k['scale']),round(plate.height*k['scale'])),Image.Resampling.LANCZOS)
     need(p.width<=w-8 and p.height<=h-8,'animated title too large')
     if c['anchor']=='screen':need(p.height+2*abs(k['dy'])<=h/3-8,'caption does not fit selected screen region')
     p.putalpha(p.getchannel('A').point(lambda v:round(v*k['opacity'])))
     if c['anchor']=='object':x,y=relation_center(object_bbox,(p.width,p.height),c['relation'],c['gap_px'])
     raw=(round(x+k['dx']-p.width/2),round(y+k['dy']-p.height/2));pos=(max(4,min(w-p.width-4,raw[0])),max(4,min(h-p.height-4,raw[1])));clamped=pos!=raw
     layer=Image.new('RGBA',(w,h));layer.alpha_composite(p,pos);caption_bbox=[pos[0],pos[1],pos[0]+p.width,pos[1]+p.height]
     if c['anchor']=='object' and not relation_fits(object_bbox,caption_bbox,c['relation'],c['gap_px']):hidden='placement_out_of_bounds'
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
