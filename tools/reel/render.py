#!/usr/bin/env python3
"""Experimental reel rasterizer: canonical EME timing + explicit local motion art.
No UI/approval mutations. Requires Pillow/numpy and ffmpeg. Rendering is deterministic.
"""
import hashlib, json, math, subprocess, sys, wave
from pathlib import Path
from functools import lru_cache
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageEnhance, ImageOps

SPEC=Path(sys.argv[1]).resolve(); ROOT=SPEC.parent; S=json.loads(SPEC.read_text())
P=json.loads((ROOT/'project.eme.json').read_text()); ASSETS=ROOT/'assets';ASSETS.mkdir(exist_ok=True)
FPS=30; W,H=P['canvas']['width'],P['canvas']['height']; N=P['timebase']['durationTicks']//4000
if (W,H)!=(1080,1920):raise ValueError('This art direction currently requires a 1080x1920 canvas')
SHOTS=sorted([c for c in P['clips'] if c['type']=='video'],key=lambda c:c['startTick'])
CAPTIONS=[c for c in P['clips'] if c['type']=='text']; RED=(235,32,48); WHITE=(255,247,235)
FONTS=Path('/System/Library/Fonts/Supplemental')
FONT={'sans':'Futura.ttc','heavy':'Arial Black.ttf','serif':'Georgia Italic.ttf','condensed':'DIN Condensed Bold.ttf'}
def run(args): subprocess.run(['ffmpeg','-nostdin','-hide_banner','-loglevel','error','-y']+args,check=True)
def source_time(t):
    tick=round(t*120000)
    for c in SHOTS:
        if c['startTick']<=tick<c['startTick']+c['durationTicks']:
            return (c['source']['trimInTick']+tick-c['startTick'])/120000
    return SHOTS[-1]['source']['trimOutTick']/120000

def create_lut():
    a=.17883277;b=1-4*a;c=.5-a*math.log(4*a)
    def inv(v): return v*v/3 if v<=.5 else (math.exp((v-c)/a)+b)/12
    def convert(r,g,b):
        v=[inv(x) for x in (r,g,b)];y=.2627*v[0]+.678*v[1]+.0593*v[2]
        v=[x*max(y,1e-8)**.2*1000/203 for x in v]
        v=[1.6605*v[0]-.5876*v[1]-.0728*v[2],-.1246*v[0]+1.1329*v[1]-.0083*v[2],-.0182*v[0]-.1006*v[1]+1.1187*v[2]]
        def enc(x):
            x=max(0,x);x=x if x<=.65 else .65+.35*(1-math.exp(-(x-.65)/.35))
            return 12.92*x if x<=.0031308 else 1.055*x**(1/2.4)-.055
        return [enc(x) for x in v]
    with (ASSETS/'hlg-to-sdr.cube').open('w') as f:
        f.write('TITLE "BT2100 HLG1000 to Rec709 SDR203"\nLUT_3D_SIZE 33\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n')
        for b0 in range(33):
            for g in range(33):
                for r in range(33): f.write(' '.join(f'{v:.7f}' for v in convert(r/32,g/32,b0/32))+'\n')

def prepare():
    create_lut()
    crop=SHOTS[0]['properties']['reframing']['crop_rect']
    if any(c['properties']['reframing']['crop_rect']!=crop for c in SHOTS):
        raise ValueError('This prototype requires a shared portrait crop; different shot crops are unsupported')
    select='+'.join(f'between(n,{c["source"]["trimInTick"]//4000},{c["source"]["trimOutTick"]//4000-1})' for c in SHOTS)
    vf=(f'fps=30,select=\'{select}\',setpts=N/(30*TB),crop={crop["width"]}:{crop["height"]}:{crop["x"]}:{crop["y"]},'
        f'scale={W}:{H},format=gbrpf32le,lut3d={ASSETS}/hlg-to-sdr.cube,format=yuv444p,'
        'eq=saturation=0.72:brightness=-0.015:gamma=0.99,colorbalance=rs=-0.04:rm=-0.06:rh=-0.03:bm=0.025,format=yuv420p')
    cache_key=hashlib.sha256(json.dumps({'source':P['assets'][0]['sha256'],'filter':vf,'frames':N},sort_keys=True).encode()).hexdigest()
    cache=ASSETS/'picture-cache.json'
    cached=json.loads(cache.read_text()) if cache.exists() else {}
    if not (ASSETS/'picture-clean.mp4').exists() or cached.get('key')!=cache_key:
        print('Preparing HDR-to-SDR portrait picture...',flush=True)
        run(['-i',S['source'],'-vf',vf,'-an','-frames:v',str(N),'-c:v','libx264','-preset','fast','-crf','17','-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709',str(ASSETS/'picture-clean.mp4')])
        cache.write_text(json.dumps({'key':cache_key,'frames':N})+'\n')
    print('Preparing dialogue and original transition sounds...',flush=True)
    run(['-i',S['source'],'-vn','-af','highpass=f=75,lowpass=f=15000,afftdn=nf=-28,acompressor=threshold=0.063:ratio=3:attack=8:release=100:makeup=1.5','-ar','48000','-ac','2','-c:a','pcm_s24le',str(ASSETS/'dialogue-clean.wav')])
    sr=48000; audio=np.zeros((int(N/FPS*sr),2),dtype=np.float64);rng=np.random.default_rng(14)
    events=[(c['startTick']/120000,c['metadata']['reel']['style']) for c in CAPTIONS if c['metadata']['reel']['style'] in ['avatar','paper','automate','workflow','final','underline']]
    for t,style in events:
        d=.24; x=np.arange(int(d*sr))/sr
        noise=rng.normal(0,1,len(x)); noise=np.convolve(noise,np.ones(10)/10,mode='same')
        swoosh=noise*np.sin(np.pi*x/d)**2*.028
        hit=np.sin(2*np.pi*(95*x-100*x*x))*np.exp(-x*25)*.025
        wave0=swoosh+hit;start=max(0,int((t-.06)*sr));end=min(len(audio),start+len(x))
        audio[start:end,0]+=wave0[:end-start]*.9;audio[start:end,1]+=wave0[:end-start]
    with wave.open(str(ASSETS/'sound-design.wav'),'wb') as f:
        f.setnchannels(2);f.setsampwidth(2);f.setframerate(sr);f.writeframes((np.clip(audio,-1,1)*32767).astype('<i2').tobytes())

@lru_cache(200)
def font(kind,size):return ImageFont.truetype(str(FONTS/FONT[kind]),size)
@lru_cache(250)
def text_tile(text,kind,size,col):
    ft=font(kind,size); box=ft.getbbox(text);ww=box[2]-box[0];hh=box[3]-box[1]
    im=Image.new('RGBA',(ww+50,hh+50));d=ImageDraw.Draw(im)
    d.text((25-box[0]+2,25-box[1]+5),text,font=ft,fill=(0,0,0,115),stroke_width=3,stroke_fill=(0,0,0,90))
    d.text((25-box[0],25-box[1]),text,font=ft,fill=col,stroke_width=0)
    return im

def paste(im,tile,cx,cy,scale=1,angle=0,alpha=1):
    tile=tile.copy()
    if scale!=1:tile=tile.resize((max(1,int(tile.width*scale)),max(1,int(tile.height*scale))),Image.Resampling.BICUBIC)
    if angle:tile=tile.rotate(angle,Image.Resampling.BICUBIC,expand=True)
    if alpha<1:tile.putalpha(tile.getchannel('A').point(lambda v:int(v*alpha)))
    im.alpha_composite(tile,(int(cx-tile.width/2),int(cy-tile.height/2)))

def zoom(im,z=1.0,cx=.5,cy=.44):
    if abs(z-1)<.001:return im.copy()
    ww,hh=int(W/z),int(H/z);x=max(0,min(W-ww,int(W*cx-ww/2)));y=max(0,min(H-hh,int(H*cy-hh/2)))
    return im.crop((x,y,x+ww,y+hh)).resize((W,H),Image.Resampling.BICUBIC)

# Fixed design positions are scaled from the 1080x1920 canvas in this prototype.
grad=Image.new('RGBA',(W,H));gd=ImageDraw.Draw(grad)
for y in range(1000,H):gd.line((0,y,W,y),fill=(8,5,8,int(125*min(1,(y-1000)/750))))

def frame_art(base,s,t):
    # Straight cuts and bounded punch-ins, keeping the mouth unobstructed.
    z=1.0
    if 7.76<s<10.8:z=1.07
    if 11.06<s<14.04:z=1.035
    if 19.2<s<21.5:z=1.06
    im=zoom(base,z).convert('RGBA')
    if 7.76<s<10.8:
        gray=ImageOps.grayscale(im).convert('RGBA');im=Image.blend(im,gray,.92)
    if 5.74<s<7.53:
        bg=Image.new('RGBA',(W,H),(61,9,20,255))
        # Three photographic panels echo the reference collage and the AI-avatar line.
        for j,(x,y,ang,scale0) in enumerate([(135,770,9,.53),(945,790,-9,.53),(540,720,-2,.68)]):
            photo=base.resize((int(W*scale0),int(H*scale0)),Image.Resampling.BICUBIC).convert('RGBA')
            photo=ImageOps.expand(photo,border=6,fill=(245,232,218,255))
            if j<2:photo=ImageEnhance.Color(photo).enhance(.25)
            e=min(1,max(0,(s-5.74-j*.08)/.22));paste(bg,photo,x,y+90*(1-e),angle=ang)
        im=bg
    if 16.07<s<16.93:
        im=Image.new('RGBA',(W,H),(235,224,205,255))
        for x,y,a in [(510,765,8),(550,760,-5)]:
            photo=base.resize((700,1244),Image.Resampling.BICUBIC).convert('RGBA');photo=ImageOps.expand(photo,border=14,fill='white');paste(im,photo,x,y,angle=a)
    if 21.5<s<22.867:
        im=Image.blend(base.convert('RGBA'),Image.new('RGBA',(W,H),(77,0,16,255)),.73)
        d=ImageDraw.Draw(im)
        for j,label in enumerate(['SHOOT','EDIT','PUBLISH']):
            x=80+j*320;y=1580;active=s>21.55+j*.3
            d.rounded_rectangle((x,y,x+280,y+116),radius=13,fill=(*RED,255) if active else (41,17,22,255),outline=WHITE,width=2)
            paste(im,text_tile(label,'sans',36,WHITE),x+140,y+58)
            if j<2:d.line((x+290,y+58,x+313,y+58),fill=WHITE,width=3)
    # Very brief displaced strips, then resolve to a clean face.
    if 11.07<s<11.33:
        for yy,hh,dx in [(320,140,42),(620,150,-44),(910,115,28)]:
            strip=im.crop((0,yy,W,yy+hh));im.paste(strip,(dx,yy))
    im.alpha_composite(grad)
    return im

BOUNDS=[]
def typography(im,c,t,s):
    a=c['startTick']/120000;dur=c['durationTicks']/120000;local=t-a;m=c['metadata']['reel'];style=m['style']
    # Canonical text remains authoritative when the project is revised.
    actual=c['typography']['text'].split('\n')
    lines=[[txt]+m['lines'][min(i,len(m['lines'])-1)][1:] for i,txt in enumerate(actual)]
    max_width=900
    # Titles sit over the shirt, clear of the eyes and mouth, within reel-safe margins.
    center_y=1390
    if style=='avatar':center_y=1480
    if style=='paper':center_y=1510
    if style=='workflow':center_y=1270
    if style=='final':center_y=1400
    items=[]
    for i,(txt,kind,color,size) in enumerate(lines):
        col=RED if color=='red' else WHITE
        tile=text_tile(txt,kind,size,col)
        if tile.width>max_width:tile=tile.resize((max_width,int(tile.height*max_width/tile.width)),Image.Resampling.LANCZOS)
        items.append(tile)
    heights=[it.height-20 for it in items];total=sum(heights);yy=center_y-total/2
    for i,tile in enumerate(items):
        reveal=m.get('reveal',[m['in']]*len(lines))[i] if i<len(m.get('reveal',lines)) else m['in']
        age=max(0,s-reveal)
        if s+1/60<reveal:yy+=heights[i];continue
        q=min(1,age/.18);ease=1-(1-q)**3
        sc=.83+.17*ease+.04*math.sin(q*math.pi)
        angle=(-4 if i%2==0 else 3) if style in ['tilt','intro','feeling'] else 0
        if style=='final' and i==1:angle=4
        x=W/2+(20 if i%2 else -15);cy=yy+heights[i]/2+45*(1-ease)
        paste(im,tile,x,cy,scale=sc,angle=angle,alpha=min(1,age/.07+.2))
        yy+=heights[i]
    d=ImageDraw.Draw(im)
    if style in ['underline','feeling']:
        y=int(center_y+total/2+17);q=min(1,local/.3);end=int(230+620*q)
        d.line([(230,y),(380,y-7),(570,y-4),(end,y+2)],fill=RED,width=7)
    if style=='frame':
        y=int(center_y-total/2-25)
        for x,k in [(115,1),(965,-1)]:
            d.line([(x+60*k,y),(x,y),(x,y+65)],fill=WHITE,width=5)
            d.line([(x+60*k,y+total+50),(x,y+total+50),(x,y+total-15)],fill=WHITE,width=5)
    if style in ['intro','final']:
        # Three little hand-drawn attention rays.
        q=min(1,local/.18)
        for j in range(3):
            x=820+j*38;y=1170-abs(j-1)*15
            d.line((x,y,x+int((15+j*6)*q),y-int((48-j*8)*q)),fill=WHITE,width=6)
    if style=='strike':
        # Underline the key phrase; do not obscure the words.
        y=int(center_y+total/2+12);d.line((205,y,875,y-8),fill=RED,width=7)
    return im

def render():
    if not (ASSETS/'master.wav').exists():raise RuntimeError('Run Node authoring entry point first to master EME audio')
    decoder=subprocess.Popen(['ffmpeg','-v','error','-threads','2','-filter_threads','2','-i',str(ASSETS/'picture-clean.mp4'),'-f','rawvideo','-pix_fmt','rgb24','-'],stdout=subprocess.PIPE)
    log=(ROOT/'render.log').open('w')
    encoder=subprocess.Popen(['ffmpeg','-nostdin','-v','error','-y','-filter_threads','2','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{H}','-r','30','-i','-',
        '-i',str(ASSETS/'master.wav'),'-map','0:v','-map','1:a','-vf','scale=out_color_matrix=bt709:out_range=tv','-c:v','libx264','-preset','fast','-crf','18','-pix_fmt','yuv420p',
        '-threads','2','-c:a','aac','-b:a','256k','-ar','48000','-ac','2','-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709',
        '-movflags','+faststart','-t',str(N/30),'-map_metadata','-1',str(ROOT/'recreated-reel.mp4')],stdin=subprocess.PIPE,stderr=log)
    samples={15,48,110,173,220,263,330,385,450,500,550,605}
    for n in range(N):
        data=decoder.stdout.read(W*H*3)
        if len(data)!=W*H*3:raise RuntimeError(f'Incomplete frame at {n}/{N}')
        t=n/30;s=source_time(t);im=frame_art(Image.frombytes('RGB',(W,H),data),s,t)
        active=[c for c in CAPTIONS if c['startTick']<=n*4000<c['startTick']+c['durationTicks']]
        if len(active)>1:raise RuntimeError('Overlapping caption clips')
        if active:im=typography(im,active[0],t,s)
        if n in samples:im.convert('RGB').resize((360,640)).save(ROOT/'analysis'/f'edit-{n:04}.jpg')
        if n==48:im.convert('RGB').save(ROOT/'poster.jpg',quality=95)
        encoder.stdin.write(im.convert('RGB').tobytes())
        if n%90==0:print(f'Rendered {n}/{N} frames',flush=True)
    encoder.stdin.close();decoder.stdout.close()
    if decoder.wait()!=0 or encoder.wait()!=0:raise RuntimeError('Video process failed; see render.log')
    tiles=[Image.open(ROOT/'analysis'/f'edit-{n:04}.jpg') for n in sorted(samples)]
    sheet=Image.new('RGB',(4*360,3*680),(24,24,26));d=ImageDraw.Draw(sheet)
    for i,(n,tile) in enumerate(zip(sorted(samples),tiles)):
        x=(i%4)*360;y=(i//4)*680;sheet.paste(tile,(x,y));d.text((x+12,y+649),f'{n/30:.2f}s',font=font('sans',20),fill='white')
    sheet.save(ROOT/'analysis'/'edit-contact.jpg',quality=90)
    print(f'Finished {N} frames / {N/30:.3f}s',flush=True)

if __name__=='__main__':
    if '--prepare' in sys.argv:prepare()
    else:render()
