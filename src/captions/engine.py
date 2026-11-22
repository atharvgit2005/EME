"""Executable caption styling on a frozen video plate and frame-indexed cue sheet.

This dedicated core tool does not alter the legacy canonical renderer or Studio.
Unsupported requests are explicit; model outputs are never repaired here.
"""
from pathlib import Path
import json, hashlib, subprocess, math, re, shutil
import numpy as np
import cv2
from PIL import Image, ImageDraw, ImageFont, ImageFilter

FAMILIES={'cinematic','editorial','extruded','behind_subject'}
STYLE_KEYS={'family','font','size_px','x','y','max_width','color','accent','emphasis','motion','depth','yaw'}
FONTS={'serif':'InstrumentSerif-Regular.ttf','sans':'ArchivoBlack-Regular.ttf','condensed':'Anton-Regular.ttf'}
DEFAULT={'family':'editorial','font':'sans','size_px':22,'x':.5,'y':.76,'max_width':.82,'color':'#f4f1ea','accent':'#d8b79a','emphasis':[],'motion':'none','depth':0,'yaw':0}
def sha(p): return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def require(ok,message):
    if not ok: raise ValueError(message)
def number(x): return type(x) in (int,float) and math.isfinite(x)

def validate(project,plan):
    require(set(plan)=={'schema_version','project_id','decision','operations','reason'},'plan fields')
    require(plan['schema_version']=='eme.caption-plan.v1' and plan['project_id']==project['id'],'project binding')
    require(plan['decision'] in {'edit','preserve','needs_input','requires_tool'},'decision')
    require(isinstance(plan['reason'],str) and 0<len(plan['reason'])<=500,'reason')
    ops=plan['operations']; require(isinstance(ops,list),'operations list')
    require(bool(ops)==(plan['decision']=='edit'),'decision/operations mismatch')
    cues={c['id']:c for c in project['cues']}; require(len(cues)==len(project['cues']),'duplicate source cue ID')
    seen=set()
    for op in ops:
        require(isinstance(op,dict) and set(op)=={'op','cue_id','style'} and op['op']=='style_cue','operation fields')
        cid=op['cue_id']; require(cid in cues and cid not in seen,'unknown or duplicate cue ID'); seen.add(cid)
        require(not cues[cid].get('protected',False),'protected cue')
        s=op['style']; require(isinstance(s,dict) and set(s)==STYLE_KEYS,'complete style fields')
        require(s['family'] in FAMILIES and s['font'] in FONTS,'style capability')
        for k,lo,hi in [('size_px',16,56),('x',.1,.9),('y',.1,.84),('max_width',.35,.88),('depth',0,.15),('yaw',-25,25)]:
            require(number(s[k]) and lo<=s[k]<=hi,k)
        require(s['motion'] in {'none','fade','rise'},'unsupported motion')
        require(all(isinstance(s[k],str) and re.fullmatch(r'#[0-9a-fA-F]{6}',s[k]) for k in ['color','accent']),'color')
        e=s['emphasis'];require(isinstance(e,list) and len(set(e))==len(e) and all(type(i)==int and 0<=i<len(cues[cid]['text'].split()) for i in e),'emphasis word indexes')
        if s['family']=='extruded':
            require(project['capabilities'].get('extrusion') and .02<=s['depth']<=.15,'extrusion unavailable or flat depth')
            require(not e and len(cues[cid]['text'].split())<=4,'extrusion supports short complete titles, no mixed face materials')
            require(cues[cid]['kind']=='title','speech accessibility: extrusion only for decorative titles')
        else: require(s['depth']==0 and s['yaw']==0,'flat type cannot claim 3D geometry')
        if s['family']=='behind_subject':
            require(project['capabilities'].get('person_matte'),'source-bound matte unavailable')
            require(cues[cid]['kind']=='title','spoken captions must stay in foreground')
            require(not e,'behind-subject titles use a single material')
    return True

def flat_plate(text,s,width,font_root):
    scale=3; size=round(s['size_px']*scale)
    font=ImageFont.truetype(str(Path(font_root)/FONTS[s['font']]),size)
    maxw=round(width*s['max_width']*scale)
    words=text.split();lines=[];line=[]
    for i,word in enumerate(words):
        trial=' '.join(w for _,w in line+[(i,word)])
        if line and font.getlength(trial)>maxw:lines.append(line);line=[]
        require(font.getlength(word)<=maxw,'single word exceeds requested width')
        line.append((i,word))
    if line:lines.append(line)
    require(len(lines)<=3,'caption exceeds three lines; supply shorter cues')
    lineh=round(size*1.2);pad=scale*5
    im=Image.new('RGBA',(maxw+pad*2,lineh*len(lines)+pad*2));d=ImageDraw.Draw(im)
    for j,line in enumerate(lines):
        full=' '.join(w for _,w in line);x=(im.width-font.getlength(full))/2
        for i,word in line:
            color=s['accent'] if i in s['emphasis'] else s['color']
            d.text((x,pad+j*lineh),word,font=font,fill=color,anchor='lt',stroke_width=1,stroke_fill='#161616')
            x+=font.getlength(word+' ')
    # Shadow is part of the authored style, not an auto contrast fallback.
    a=im.getchannel('A');shadow=Image.new('RGBA',im.size,(0,0,0,0));shadow.putalpha(a.filter(ImageFilter.GaussianBlur(2*scale)).point(lambda x:int(x*.65)))
    im=Image.alpha_composite(shadow,im);bbox=im.getbbox();require(bbox is not None,'empty text')
    im=im.crop(bbox);return im.resize((round(im.width/scale),round(im.height/scale)),Image.Resampling.LANCZOS)

def make_plate(text,s,width,resources):
    if s['family']!='extruded':return flat_plate(text,s,width,resources['fonts'])
    spec={'text':text,'font':str(Path(resources['fonts'])/FONTS[s['font']]),'extrude':s['depth'],'yaw':s['yaw'],'pitch':5,'bevel':.008,'color':s['color'],'width':810,'height':600}
    cache=Path(resources['cache']);cache.mkdir(parents=True,exist_ok=True)
    key=hashlib.sha256((json.dumps(spec,sort_keys=True)+sha(Path(__file__).with_name('blender_text.py'))).encode()).hexdigest()[:24]
    png=cache/f'{key}.png';blend=cache/f'{key}.blend';spec.update(output=str(png),blend=str(blend))
    if not png.exists():
        sp=cache/f'{key}.json';sp.write_text(json.dumps(spec))
        with (cache/f'{key}.log').open('w') as log:
            subprocess.run([resources['blender'],'-b','--python',str(Path(__file__).with_name('blender_text.py')),'--',str(sp)],stdout=log,stderr=subprocess.STDOUT,check=True,timeout=180)
    im=Image.open(png).convert('RGBA');bbox=im.getbbox();require(bbox is not None,'empty 3D plate');im=im.crop(bbox)
    # size_px describes visible cap height; width remains a hard layout constraint.
    factor=min(s['size_px']*1.4/im.height,width*s['max_width']/im.width)
    return im.resize((max(1,round(im.width*factor)),max(1,round(im.height*factor))),Image.Resampling.LANCZOS)

def readable_plate(plate):
    """Documented soft charcoal scrim around foreground typography, never a hard box."""
    pad=12;out=Image.new('RGBA',(plate.width+2*pad,plate.height+2*pad))
    mask=Image.new('L',out.size);draw=ImageDraw.Draw(mask)
    draw.rounded_rectangle((pad-4,pad-3,pad+plate.width+4,pad+plate.height+3),radius=10,fill=125)
    out.putalpha(mask.filter(ImageFilter.GaussianBlur(7)))
    out.alpha_composite(plate,(pad,pad));return out

def render(project,plan,output,resources):
    validate(project,plan);output=Path(output);output.mkdir(parents=True,exist_ok=False)
    source=Path(project['source']['path']);require(sha(source)==project['source']['sha256'],'source hash')
    cap=cv2.VideoCapture(str(source));w=int(cap.get(cv2.CAP_PROP_FRAME_WIDTH));h=int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT));fps=cap.get(cv2.CAP_PROP_FPS);n=int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
    require((w,h)==(project['width'],project['height']) and abs(fps-project['fps'])<.0001 and n==project['frames'],'source dimensions/timing')
    styles={c['id']:c.get('style') for c in project['cues']}
    styles.update({o['cue_id']:o['style'] for o in plan['operations']})
    matte=None
    if any(s and s['family']=='behind_subject' for s in styles.values()):
        matte=Path(project['matte']);m=json.loads((matte/'manifest.json').read_text())
        require(m['source_sha256']==project['source']['sha256'] and m['frames']==n and (m['width'],m['height'])==(w,h),'matte source binding')
        for row in m['records']:require(sha(matte/f"{row['frame']:06d}.png")==row['sha256'],'matte frame changed')
    plates={c['id']:make_plate(c['text'],styles[c['id']],w,resources) for c in project['cues'] if styles[c['id']]}
    for c in project['cues']:
        require(type(c['start_frame'])==type(c['end_frame'])==int and 0<=c['start_frame']<c['end_frame']<=n,'cue interval')
        if c['id'] not in plates: continue
        im=plates[c['id']];s=styles[c['id']];x=round(s['x']*w-im.width/2);y=round(s['y']*h-im.height/2)
        require(x>=w*.04 and x+im.width<=w*.96 and y>=h*.04 and y+im.height+8<=h*.9,'text clipping or unsafe edge')
        im.save(output/f"{c['id']}-plate.png")
    cmd=['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{w}x{h}','-r',str(fps),'-i','-','-i',str(source),'-map','0:v:0','-map','1:a?','-c:v','libx264','-crf','18','-preset','veryfast','-pix_fmt','yuv420p','-c:a','copy','-movflags','+faststart',str(output/'render.mp4')]
    proc=subprocess.Popen(cmd,stdin=subprocess.PIPE);rows=[]
    try:
        for i in range(n):
            ok,bgr=cap.read();require(ok,'decoder ended early');rgb=cv2.cvtColor(bgr,cv2.COLOR_BGR2RGB);base=Image.fromarray(rgb).convert('RGBA');details=[]
            for c in project['cues']:
                if not c['start_frame']<=i<c['end_frame'] or c['id'] not in plates: continue
                s=styles[c['id']];p=plates[c['id']];age=i-c['start_frame'];remaining=c['end_frame']-i
                fade=min(1,(age+1)/6,remaining/6) if s['motion']!='none' else 1
                rise=round(8*(1-min(1,age/6))**2) if s['motion']=='rise' else 0
                x=round(s['x']*w-p.width/2);y=round(s['y']*h-p.height/2)+rise
                layer=Image.new('RGBA',(w,h))
                if s['family']!='behind_subject':layer.alpha_composite(readable_plate(p),(x-12,y-12))
                else:layer.alpha_composite(p,(x,y))
                a=np.array(layer.getchannel('A'),dtype=float)*fade;unmasked=float(a.sum())
                if s['family']=='behind_subject':a*=1-cv2.imread(str(matte/f'{i:06d}.png'),cv2.IMREAD_GRAYSCALE)/255
                visible=float(a.sum())/max(unmasked,1)
                require(visible>=.75,'occlusion hides more than 25% of title')
                layer.putalpha(Image.fromarray(np.round(a).astype(np.uint8)));base=Image.alpha_composite(base,layer)
                details.append({'cue':c['id'],'bbox':[x,y,p.width,p.height],'visible_fraction':round(visible,4),'opacity':round(fade,4)})
            frame=np.array(base.convert('RGB'));proc.stdin.write(frame.tobytes())
            rows.append({'frame':i,'active':details,'preencode_unchanged':bool(np.array_equal(frame,rgb))})
            if i in {0,30,60,90,120,n-1}:base.convert('RGB').save(output/f'frame-{i:04d}.jpg',quality=92)
        proc.stdin.close();require(proc.wait(timeout=60)==0,'encoder failure')
    except BaseException:
        proc.kill();raise
    finally:cap.release()
    for name,data in [('project.json',project),('plan.json',plan),('frames.json',rows)]: (output/name).write_text(json.dumps(data,indent=2))
    probe=json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams','v:0','-count_frames','-show_streams','-of','json',str(output/'render.mp4')]))['streams'][0]
    require(int(probe['nb_read_frames'])==n,'output frame count')
    subprocess.run(['ffmpeg','-v','error','-i',str(output/'render.mp4'),'-f','null','-'],check=True,timeout=60)
    def audio_hash(path):
        return hashlib.sha256(subprocess.check_output(['ffmpeg','-v','error','-i',str(path),'-map','0:a?','-c','copy','-f','data','-'])).hexdigest()
    require(audio_hash(source)==audio_hash(output/'render.mp4'),'audio packets changed')
    report={'passed':True,'frames':n,'width':w,'height':h,'source_sha256':sha(source),'render_sha256':sha(output/'render.mp4'),'audio_packets_unchanged':True,'crop_and_timing_changed':False,'active_frames':sum(bool(r['active']) for r in rows),'visual_review':'pending'}
    (output/'validation.json').write_text(json.dumps(report,indent=2));return report
