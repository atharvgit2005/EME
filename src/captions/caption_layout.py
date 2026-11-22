"""Exact font geometry and frame-by-frame feasibility for model-produced plans.
This tool reports measurements; it never rewrites text, timing, or placement.
"""
from pathlib import Path
from PIL import Image,ImageDraw,ImageFont
from cinematic import need,interpolate
from caption_regions import validate,screen_center
from region_caption import relation_center,relation_fits

def make_plate(c,width,fonts):
 font=ImageFont.truetype(str(Path(fonts)/('ArchivoBlack-Regular.ttf' if c['font']=='bold' else 'InstrumentSerif-Regular.ttf')),c['font_px'])
 lines=[];line=''
 for word in c['text'].split():
  need(font.getlength(word)<=width-32,'word too wide at chosen font size')
  trial=(line+' '+word).strip()
  if font.getlength(trial)>width-32:lines.append(line);line=word
  else:line=trial
 if line:lines.append(line)
 need(len(lines)<=3,'too many title lines')
 text='\n'.join(lines);bbox=ImageDraw.Draw(Image.new('RGB',(1,1))).multiline_textbbox((0,0),text,font=font,spacing=4)
 channels=[int(c['color'][i:i+2],16)/255 for i in [1,3,5]]
 light=sum(v*k for v,k in zip(channels,[.2126,.7152,.0722]))>.5
 plate=Image.new('RGBA',(bbox[2]-bbox[0]+24,bbox[3]-bbox[1]+20));d=ImageDraw.Draw(plate)
 d.rounded_rectangle((0,0,plate.width-1,plate.height-1),radius=8,fill=(8,12,16,245) if light else (250,248,243,245))
 d.multiline_text((12-bbox[0],10-bbox[1]),text,font=font,fill=c['color'],spacing=4,align='center',stroke_width=1,stroke_fill='#080c10' if light else '#faf8f3')
 return plate

def position(c,k,size,width,height,box=None):
 tw,th=size
 x,y=screen_center(width,height,c['screen_region']) if c['anchor']=='screen' else relation_center(box,size,c['relation'],c['gap_px'])
 raw=(round(x+k['dx']-tw/2),round(y+k['dy']-th/2))
 pos=(max(4,min(width-tw-4,raw[0])),max(4,min(height-th-4,raw[1])))
 bounds=[pos[0],pos[1],pos[0]+tw,pos[1]+th]
 fits=tw<=width-8 and th<=height-8
 if c['anchor']=='screen':fits=fits and th+2*abs(k['dy'])<=height/3-8
 else:fits=fits and relation_fits(box,bounds,c['relation'],c['gap_px'])
 return pos,bounds,pos!=raw,bool(fits)

def preflight(plan,context,track,fonts):
 validate(plan,context)
 if plan['decision']!='edit':return dict(ok=False,errors=['No executable edit supplied'],frames=[])
 c=plan['caption'];w,h=context['width'],context['height'];errors=[];rows=[]
 try:plate=make_plate(c,w,fonts)
 except ValueError as e:return dict(ok=False,errors=[str(e)],frames=[])
 for i in range(c['start_frame'],c['end_frame']):
  k=interpolate(c['keyframes'],i-c['start_frame']);r=track['records'][i] if c['anchor']=='object' else None
  if r is not None and not r['observed']:
   rows.append(dict(frame=i,observed=False,fits=None));continue
  size=tuple(round(v*k['scale']) for v in plate.size)
  _,bbox,adjusted,fits=position(c,k,size,w,h,r['bbox'] if r else None)
  rows.append(dict(frame=i,observed=True,fits=fits,caption_bbox=bbox,edge_adjusted=adjusted))
 bad=[r['frame'] for r in rows if r['fits'] is False]
 boxes=[track['records'][r['frame']]['bbox'] for r in rows if r['observed']] if c['anchor']=='object' else []
 budgets={side:min(fn(b) for b in boxes) for side,fn in {'above':lambda b:b[1]-4,'below':lambda b:h-4-b[1]-b[3],'left':lambda b:b[0]-4,'right':lambda b:w-4-b[0]-b[2]}.items()} if boxes else {}
 if bad:errors.append(f'Your {plate.width}x{plate.height} px text plate cannot fit on {len(bad)} observed frames (first frames {bad[:8]}). Minimum room from target edge to frame inset in pixels: {budgets}. For above/below the scaled plate HEIGHT plus gap must fit; for left/right its WIDTH plus gap must fit. Choose fitting wording, font, scale, gap and a permitted relation yourself. Do not shorten the required cue to evade this check.')
 return dict(ok=not errors,errors=errors,plate_size=list(plate.size),no_space_frames=bad,tracking_lost_frames=sum(not r['observed'] for r in rows),minimum_room_px=budgets,frames=rows)
