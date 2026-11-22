"""2.5D typography: flat, editable phrase layers with authored perspective and motion.

No extrusion, inferred word onsets or claimed 3D camera solve. All cue copy/timing
is bound to the project. This is a separate v2 tool, not an amendment of v24 scores.
"""
from pathlib import Path
import json,math,hashlib,subprocess,re
import cv2
import numpy as np
from PIL import Image,ImageDraw,ImageFont,ImageFilter

KEYS={'treatment','font_pair','font_px','emphasis','color','accent','center','width','tilt','perspective','motion','stagger_frames','occlusion'}
def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def need(ok,msg):
    if not ok:raise ValueError(msg)
def numeric(x):return type(x) in (int,float) and math.isfinite(x)

def validate(project,plan):
    need(isinstance(plan,dict) and set(plan)=={'schema_version','project_id','decision','operations','reason'},'plan fields')
    need(plan['schema_version']=='eme.caption-plan.v2' and plan['project_id']==project['id'],'project binding')
    need(plan['decision'] in {'edit','preserve','needs_input','requires_tool'},'decision')
    need(isinstance(plan['reason'],str) and bool(plan['reason'].strip()),'reason must be a nonempty string')
    ops=plan['operations'];need(isinstance(ops,list) and bool(ops)==(plan['decision']=='edit'),'decision/operations')
    cues={c['id']:c for c in project['cues']};need(len(cues)==len(project['cues']),'duplicate cue IDs');seen=set()
    for op in ops:
        need(isinstance(op,dict) and set(op)=={'op','cue_id','design'} and op['op']=='compose_cue','operation fields')
        cid=op['cue_id'];need(cid in cues and cid not in seen,'unknown/duplicate cue');seen.add(cid);cue=cues[cid]
        need(not cue.get('protected'),'protected cue');d=op['design'];need(isinstance(d,dict) and set(d)==KEYS,'complete design fields')
        need(d['treatment'] in {'mixed_stack','arc','perspective'},'treatment')
        need(d['font_pair'] in {'sans_italic','serif_sans'},'font pair')
        for k,low,high in [('font_px',16,42),('width',.4,.88),('tilt',-18,18),('perspective',-.35,.35)]:need(numeric(d[k]) and low<=d[k]<=high,k)
        need(isinstance(d['center'],list) and len(d['center'])==2 and all(numeric(v) and .08<=v<=.88 for v in d['center']),'normalized center')
        need(d['motion'] in {'none','settle','drift','push'},'motion')
        need(type(d['stagger_frames'])==int and 0<=d['stagger_frames']<=5,'stagger frames')
        need(type(d['occlusion'])==bool,'occlusion boolean')
        need(all(isinstance(d[k],str) and re.fullmatch(r'#[0-9a-fA-F]{6}',d[k]) for k in ['color','accent']),'color')
        words=cue['text'].split();e=d['emphasis'];need(isinstance(e,list) and len(set(e))==len(e) and all(type(i)==int and 0<=i<len(words) for i in e),'word indices')
        need(d['treatment']=='perspective' or d['perspective']==0,'perspective only belongs to perspective treatment')
        if cue['kind']=='speech':need(d['stagger_frames']==0 and not d['occlusion'],'speech stays fully visible; phrase timing cannot imply word onsets')
        if d['occlusion']:need(bool(project.get('matte')) and project['capabilities'].get('person_matte'),'complete source-bound matte required')
        need((len(words)-1)*d['stagger_frames']+12<cue['end_frame']-cue['start_frame'],'not enough time to read complete phrase')
    return True

def word_plate(word,font_path,size,color):
    scale=3;f=ImageFont.truetype(str(font_path),round(size*scale));box=f.getbbox(word);w=math.ceil(f.getlength(word));h=box[3]-box[1];pad=9
    im=Image.new('RGBA',(w+pad*2,h+pad*2));dr=ImageDraw.Draw(im);dr.text((pad,pad-box[1]),word,font=f,fill=color)
    return im.resize((max(1,round(im.width/scale)),max(1,round(im.height/scale))),Image.Resampling.LANCZOS)

def prepare(cue,d,w,font_root):
    fonts={'sans_italic':('InstrumentSerif-Italic.ttf','ArchivoBlack-Regular.ttf'),'serif_sans':('InstrumentSerif-Regular.ttf','ArchivoBlack-Regular.ttf')}
    regular,bold=fonts[d['font_pair']];words=cue['text'].split();plates=[]
    for i,word in enumerate(words):
        emphasized=i in d['emphasis'];plates.append(word_plate(word,Path(font_root)/(bold if emphasized else regular),d['font_px']*(1.15 if emphasized else 1),d['accent'] if emphasized else d['color']))
    maxw=round(w*d['width']);gap=max(3,round(d['font_px']*.12));positions=[]
    if d['treatment']=='arc':
        need(len(words)<=6,'arc supports up to six words')
        # Advance individual glyphs along a circular baseline. Compressing word
        # centres onto an ellipse makes adjacent words overlap at its ends.
        runs=[];total=0.;word_gap=d['font_px']*.28
        for i,word in enumerate(words):
            emphasized=i in d['emphasis'];size=d['font_px']*(1.15 if emphasized else 1)
            font=Path(font_root)/(bold if emphasized else regular);f=ImageFont.truetype(str(font),round(size*3));run=[]
            for j,ch in enumerate(word):
                left=f.getlength(word[:j])/3;right=f.getlength(word[:j+1])/3
                run.append((word_plate(ch,font,size,d['accent'] if emphasized else d['color']),total+(left+right)/2))
            total+=f.getlength(word)/3+word_gap;runs.append(run)
        total-=word_gap;need(total<=maxw*1.04,'arc phrase too wide; choose smaller type or another layout')
        span=math.radians(90);radius=total/span;glyphs=[]
        for run in runs:
            group=[]
            for p,advance in run:
                a=span*(advance/total-.5);q=p.rotate(-math.degrees(a),resample=Image.Resampling.BICUBIC,expand=True)
                group.append((q,round(radius*math.sin(a)-q.width/2),round(radius*(1-math.cos(a))-q.height/2)))
            glyphs.append(group)
        left=min(x for run in glyphs for p,x,y in run)-4;top=min(y for run in glyphs for p,x,y in run)-4
        pw=max(x+p.width for run in glyphs for p,x,y in run)-left+4;ph=max(y+p.height for run in glyphs for p,x,y in run)-top+4
        layers=[]
        for run in glyphs:
            layer=Image.new('RGBA',(pw,ph))
            for p,x,y in run:layer.alpha_composite(p,(x-left,y-top))
            layers.append(layer)
        return layers
    else:
        lines=[];line=[];used=0
        for i,p in enumerate(plates):
            need(p.width<=maxw,'word wider than requested layout')
            if line and used+gap+p.width>maxw:lines.append(line);line=[];used=0
            line.append(i);used+=p.width+(gap if len(line)>1 else 0)
        if line:lines.append(line)
        need(len(lines)<=3,'phrase requires more than three lines');y=0;pw=maxw
        for line in lines:
            linew=sum(plates[i].width for i in line)+gap*(len(line)-1);lineh=max(plates[i].height for i in line);x=(maxw-linew)//2
            for i in line:positions.append((plates[i],x,y+(lineh-plates[i].height)//2));x+=plates[i].width+gap
            y+=lineh+2
        ph=y+4
    layers=[]
    for p,x,y in positions:
        layer=Image.new('RGBA',(pw,ph));layer.alpha_composite(p,(x,y));layers.append(layer)
    return layers

def transform(plate,d,age,length):
    t=min(1,max(0,age/9));ease=1-(1-t)**3;progress=max(0,min(1,age/max(1,length-1)));scale=1.;dy=0.;dx=0.;extra_rotation=0.;blur=0.
    if d['motion']=='settle':scale=.84+.16*ease;dy=14*(1-ease);extra_rotation=7*(1-ease);blur=2*(1-ease)
    elif d['motion']=='drift':dx=10*(progress-.5);dy=-5*math.sin(progress*math.pi)
    elif d['motion']=='push':scale=.94+.10*progress;blur=.4*(1-progress)
    if blur>.05:plate=plate.filter(ImageFilter.GaussianBlur(blur))
    if d['treatment']=='perspective':
        a=np.array(plate);h,w=a.shape[:2];pad=12;skew=d['perspective'];src=np.float32([[0,0],[w-1,0],[w-1,h-1],[0,h-1]])
        dst=np.float32([[pad+max(0,skew)*w*.4,pad+abs(skew)*h*.3],[pad+w-1-min(0,skew)*w*.1,pad],[pad+w-1-max(0,skew)*w*.1,pad+h-1],[pad-min(0,skew)*w*.4,pad+h-1-abs(skew)*h*.3]])
        plate=Image.fromarray(cv2.warpPerspective(a,cv2.getPerspectiveTransform(src,dst),(w+pad*2,h+pad*2),flags=cv2.INTER_CUBIC))
    plate=plate.resize((max(1,round(plate.width*scale)),max(1,round(plate.height*scale))),Image.Resampling.LANCZOS)
    plate=plate.rotate(d['tilt']+extra_rotation,resample=Image.Resampling.BICUBIC,expand=True)
    # A soft shadow supplies local contrast. No fake extruded side walls.
    pad=7;result=Image.new('RGBA',(plate.width+2*pad,plate.height+2*pad));a=Image.new('L',result.size);a.paste(plate.getchannel('A'),(pad+1,pad+2));result.putalpha(a.filter(ImageFilter.GaussianBlur(2)).point(lambda v:round(v*.7)));result.alpha_composite(plate,(pad,pad))
    return result,dx,dy

def render(project,plan,output,fonts):
    validate(project,plan);output=Path(output);output.mkdir(parents=True,exist_ok=False);source=Path(project['source']['path']);need(sha(source)==project['source']['sha256'],'source changed')
    cap=cv2.VideoCapture(str(source));w=int(cap.get(cv2.CAP_PROP_FRAME_WIDTH));h=int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT));n=int(cap.get(cv2.CAP_PROP_FRAME_COUNT));fps=cap.get(cv2.CAP_PROP_FPS)
    need((w,h,n)==(project['width'],project['height'],project['frames']) and abs(fps-project['fps'])<1e-5,'source geometry/timing')
    designs={c['id']:c.get('design') for c in project['cues']};designs.update({o['cue_id']:o['design'] for o in plan['operations']})
    matte=None
    if any(d and d['occlusion'] for d in designs.values()):
        matte=Path(project['matte']);m=json.loads((matte/'manifest.json').read_text());need(m['source_sha256']==sha(source) and m['frames']==n and (m['width'],m['height'])==(w,h),'matte binding')
        for row in m['records']:need(sha(matte/f"{row['frame']:06d}.png")==row['sha256'],'matte changed')
    words={c['id']:prepare(c,designs[c['id']],w,fonts) for c in project['cues'] if designs[c['id']]}
    for c in project['cues']:need(type(c['start_frame'])==type(c['end_frame'])==int and 0<=c['start_frame']<c['end_frame']<=n,'cue bounds')
    enc=subprocess.Popen(['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{w}x{h}','-r',str(fps),'-i','-','-i',str(source),'-map','0:v:0','-map','1:a?','-c:v','libx264','-crf','18','-preset','veryfast','-pix_fmt','yuv420p','-c:a','copy','-movflags','+faststart',str(output/'render.mp4')],stdin=subprocess.PIPE)
    records=[]
    try:
        for i in range(n):
            ok,bgr=cap.read();need(ok,'incomplete source decode');rgb=cv2.cvtColor(bgr,cv2.COLOR_BGR2RGB);base=Image.fromarray(rgb).convert('RGBA');active=[]
            for c in project['cues']:
                if not c['start_frame']<=i<c['end_frame'] or c['id'] not in words:continue
                d=designs[c['id']];age=i-c['start_frame'];length=c['end_frame']-c['start_frame'];layers=words[c['id']];plate=Image.new('RGBA',layers[0].size);visible_words=[]
                for j,layer in enumerate(layers):
                    lag=j*d['stagger_frames'];alpha=max(0,min(1,(age-lag+1)/4)) if d['stagger_frames'] else 1
                    if alpha>0:
                        q=layer.copy();q.putalpha(q.getchannel('A').point(lambda v:round(v*alpha)));plate=Image.alpha_composite(plate,q);visible_words.append(j)
                plate,dx,dy=transform(plate,d,age,length);x=round(d['center'][0]*w-plate.width/2+dx);y=round(d['center'][1]*h-plate.height/2+dy)
                layer=Image.new('RGBA',(w,h));layer.alpha_composite(plate,(x,y));before=float(np.array(plate.getchannel('A'),dtype=float).sum());a=np.array(layer.getchannel('A'),dtype=float)
                need(float(a.sum())>=before*.995,'caption clipped at canvas edge')
                if d['occlusion']:a*=1-cv2.imread(str(matte/f'{i:06d}.png'),0)/255
                visibility=float(a.sum())/max(before,1);need(visibility>=.60,'too much text hidden')
                layer.putalpha(Image.fromarray(np.round(a).astype(np.uint8)));base=Image.alpha_composite(base,layer)
                active.append({'cue':c['id'],'word_indices_visible':visible_words,'visibility':round(visibility,4),'bbox':layer.getbbox()})
            frame=np.array(base.convert('RGB'));enc.stdin.write(frame.tobytes());records.append({'frame':i,'active':active,'unchanged_before_encoding':bool(np.array_equal(frame,rgb))})
            if i in {0,15,20,30,60,90,120,135,n-1}:base.convert('RGB').save(output/f'frame-{i:04d}.jpg',quality=92)
        enc.stdin.close();need(enc.wait(timeout=60)==0,'encoding failure')
    except BaseException:enc.kill();raise
    finally:cap.release()
    probe=json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams','v:0','-show_frames','-show_entries','frame=best_effort_timestamp_time','-of','json',str(output/'render.mp4')]))['frames'];pts=[float(x['best_effort_timestamp_time']) for x in probe]
    need(len(pts)==n and max(abs(t-j/fps) for j,t in enumerate(pts))<1e-5,'output timestamp mismatch')
    subprocess.run(['ffmpeg','-v','error','-i',str(output/'render.mp4'),'-f','null','-'],check=True,timeout=60)
    def audio(p):return hashlib.sha256(subprocess.check_output(['ffmpeg','-v','error','-i',str(p),'-map','0:a?','-c','copy','-f','data','-'])).hexdigest()
    need(audio(source)==audio(output/'render.mp4'),'audio changed')
    report={'passed':True,'frames':n,'output_pts_checked':True,'audio_packets_unchanged':True,'source_framing_unchanged':True,'source_sha256':sha(source),'render_sha256':sha(output/'render.mp4'),'method':'Flat word plates, authored 2D transforms and optional source-bound foreground mask','camera_solve':False,'visual_review':'pending'}
    for name,data in [('project.json',project),('plan.json',plan),('frames.json',records),('validation.json',report)]: (output/name).write_text(json.dumps(data,indent=2))
    return report
