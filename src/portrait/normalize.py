"""Lossless upright/CFR editing copy with an explicit original-frame time map."""
import bisect, hashlib, json, math, os, subprocess, sys
from fractions import Fraction
from pathlib import Path

def sha(p):
 h=hashlib.sha256()
 with open(p,'rb') as f:
  for b in iter(lambda:f.read(1048576),b''):h.update(b)
 return h.hexdigest()

def prepare(q):
 source=Path(q['path']);original_hash=sha(source)
 if original_hash!=q['sha256']:raise ValueError('NORMALIZE_SOURCE_CHANGED')
 p=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-show_format','-show_frames','-select_streams','v:0','-show_entries','stream=width,height,r_frame_rate,time_base,start_time,duration,pix_fmt,color_transfer,color_primaries,color_space,color_range:stream_tags=rotate:stream_side_data=rotation:frame=best_effort_timestamp,duration,pkt_duration','-of','json',str(source)],timeout=120))
 s=p['streams'][0];tb=Fraction(s['time_base']);raw=[int(f['best_effort_timestamp']) for f in p['frames']];times=[(x-raw[0])*tb for x in raw]
 if not times or any(b<=a for a,b in zip(times,times[1:])):raise ValueError('NORMALIZE_INVALID_TIMESTAMPS')
 nominal=Fraction(s['r_frame_rate']);vfr=nominal<=0 or any(abs(t-Fraction(i)/nominal)>max(tb,Fraction(1,1000000)) for i,t in enumerate(times))
 rotation=next((float(d['rotation']) for d in s.get('side_data_list',[]) if 'rotation' in d),float(s.get('tags',{}).get('rotate',0)))%360
 if not vfr and not rotation:return {'path':str(source),'sha256':original_hash,'normalized':False}
 if rotation not in (0,90,180,270):raise ValueError('NORMALIZE_UNSUPPORTED_ROTATION')
 formats=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_pixel_formats','-of','json'],timeout=15))['pixel_formats']
 pixel=next((f for f in formats if f['name']==s.get('pix_fmt')),None)
 if not pixel or not pixel.get('components'):raise ValueError('NORMALIZE_PIXEL_FORMAT_UNSUPPORTED')
 if pixel.get('flags',{}).get('alpha'):raise ValueError('NORMALIZE_ALPHA_VIDEO_UNSUPPORTED')
 if s.get('color_transfer') in ('smpte2084','arib-std-b67') or max(c['bit_depth'] for c in pixel['components'])>8:raise ValueError('NORMALIZE_HDR_REQUIRES_COLOR_PIPELINE')
 # Decoding to RGB changes the matrix/range, not the transfer or primaries.
 # Preserve these explicitly so the shared SDR renderer can interpret the
 # lossless editing copy without guessing from its rotated dimensions.
 assumptions=[]
 def color_value(key,default):
  value=s.get(key)
  if value and value not in ('unknown','unspecified'):return value
  assumptions.append({'field':key,'assumed':default});return default
 matrix=color_value('color_space','bt709' if s['width']>=1280 or s['height']>576 else 'smpte170m')
 primaries=color_value('color_primaries',matrix if matrix in ('bt470bg','smpte170m') else 'bt709')
 transfer=color_value('color_transfer','bt709')
 if primaries not in ('bt709','smpte170m','bt470bg') or transfer not in ('bt709','smpte170m','iec61966-2-1'):raise ValueError('NORMALIZE_HDR_REQUIRES_COLOR_PIPELINE')
 color={'matrix':'gbr','range':'pc','primaries':primaries,'transfer':transfer,'assumptions':assumptions,'policy':'preserve source-encoded RGB values and SDR transfer/primaries; no gamma conversion'}
 last_duration=int(p['frames'][-1].get('duration') or p['frames'][-1].get('pkt_duration') or 0)*tb
 if last_duration<=0:last_duration=sorted([b-a for a,b in zip(times,times[1:])])[len(times)//2-1] if len(times)>1 else Fraction(1,30)
 end=times[-1]+last_duration
 if end>600 or len(times)>72000:raise ValueError('NORMALIZE_DURATION_LIMIT')
 # CFR container timestamps can be quantized (e.g. 33/67ms). Use the
 # already-verified nominal CFR clock so rotation does not duplicate/drop frames.
 decoded_times=times
 if not vfr:
  times=[Fraction(i)/nominal for i in range(len(times))];end=Fraction(len(times))/nominal
 fps=30;count=math.ceil(end*fps);mapping=[max(0,bisect.bisect_right(times,Fraction(i,fps))-1) for i in range(count)]
 w,h=s['width'],s['height'];w,h=(h,w) if rotation in (90,270) else (w,h)
 directory=Path(q['directory']);directory.mkdir(parents=True,exist_ok=True);out=directory/'upright-cfr.mkv';audio=directory/'aligned-audio.wav'
 if out.exists():raise ValueError('NORMALIZE_OUTPUT_EXISTS')
 streams=json.loads(subprocess.check_output(['ffprobe','-v','error','-show_streams','-of','json',str(source)]))['streams'];has_audio=any(x['codec_type']=='audio' for x in streams)
 if has_audio:
  # Shift by the video origin, preserving real audio/video start offset. first_pts
  # pads late audio and trims leading samples, without changing speech speed.
  origin=float(raw[0]*tb)
  subprocess.run(['ffmpeg','-v','error','-copyts','-i',str(source),'-map','0:a:0','-af',f'asetpts=PTS-({origin})/TB,aresample=48000:first_pts=0,apad','-t',str(count/fps),'-ac','2','-c:a','pcm_s24le','-n',str(audio)],check=True,timeout=180)
 decoder=subprocess.Popen(['ffmpeg','-v','error','-i',str(source),'-map','0:v:0','-an','-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','-'],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
 command=['ffmpeg','-v','error','-f','rawvideo','-pixel_format','rgb24','-video_size',f'{w}x{h}','-framerate','30','-i','pipe:0']
 if has_audio:command+=['-i',str(audio),'-map','0:v:0','-map','1:a:0','-c:a','pcm_s24le']
 command+=['-vf',f'setparams=range=pc:color_primaries={primaries}:color_trc={transfer}:colorspace=gbr','-c:v','ffv1','-level','3','-pix_fmt','bgr0','-map_metadata','-1','-colorspace','rgb','-color_range','pc','-color_primaries',primaries,'-color_trc',transfer,'-n',str(out)]
 encoder=subprocess.Popen(command,stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
 index=0;output=0
 try:
  while True:
   data=decoder.stdout.read(w*h*3)
   if not data:break
   if len(data)!=w*h*3 or index>=len(times):raise ValueError('NORMALIZE_DECODE_COUNT')
   while output<count and mapping[output]==index:encoder.stdin.write(data);output+=1
   index+=1
  encoder.stdin.close()
  err=encoder.stderr.read().decode()
  if decoder.wait()!=0 or encoder.wait()!=0 or index!=len(times) or output!=count:raise ValueError('NORMALIZE_FRAME_MAP_FAILED '+err[-600:])
 finally:
  decoder.stdout.close()
  if decoder.poll() is None:decoder.kill();decoder.wait()
  if encoder.poll() is None:encoder.kill();encoder.wait()
 if sha(source)!=original_hash:raise ValueError('NORMALIZE_SOURCE_CHANGED')
 original={'path':str(source),'sha256':original_hash,'width':s['width'],'height':s['height'],'rotationDegrees':rotation,'variableFrameRate':vfr,'frameCount':len(times),'frameStartSeconds':[str(t) for t in times],'decodedFrameStartSeconds':[str(t) for t in decoded_times],'clockPolicy':'original decoded timestamps for VFR; verified nominal cadence for CFR within container timebase tolerance','endSeconds':str(end),'videoOriginSeconds':str(raw[0]*tb)}
 receipt={'version':1,'original':original,'coordinateSpace':'upright_display_pixels','fps':{'num':30,'den':1},'frameCount':count,'width':w,'height':h,'outputToOriginalFrame':mapping,'sampling':'hold latest original frame on original clock at each 1/30-second timestamp; quantized CFR uses verified nominal cadence; no speed change','tailPaddingSeconds':str(Fraction(count,30)-end),'sourceRangeUnits':'seconds are original video-relative time; frames are editable-copy frames; original_frames explicitly names original decoded indices'}
 receipt['color']=color
 return {'path':str(out),'sha256':sha(out),'normalized':True,'normalization':receipt,'audioPath':str(audio) if has_audio else None}

if __name__=='__main__':
 try:print(json.dumps(prepare(json.load(sys.stdin)),separators=(',',':')))
 except Exception as e:print(json.dumps({'error':str(e)}));sys.exit(1)
