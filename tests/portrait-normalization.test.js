const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {prepareMedia}=require('../src/portrait/normalizer'),{fileHash}=require('../src/scene/service'),{resolveSourceRange}=require('../src/creative/portrait-edit');
test('VFR + 90/270 rotation: every upright RGB frame matches timestamp map; concurrent cache and receipt integrity',async t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'eme-phone-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 const src=path.join(d,'raw.mp4');execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=320x180:r=30:d=1','-vf','select=not(eq(n\\,10))','-fps_mode','vfr',src]);
 for(const angle of [90,270]){
  const input=path.join(d,angle+'.mp4');execFileSync('ffmpeg',['-v','error','-display_rotation',String(angle),'-i',src,'-c','copy',input]);const before=fileHash(input),options={root:path.join(d,'cache')};
  const [a,b]=await Promise.all([prepareMedia(input,options),prepareMedia(input,options)]);assert.equal(a.path,b.path);assert.equal(a.normalization.original.rotationDegrees,angle);assert.equal(a.normalization.original.variableFrameRate,true);assert.equal(a.normalization.width,180);assert.equal(a.normalization.height,320);
  const color=require('../src/renderers/sdr-color').profile(a.path);assert.equal(color.matrix,'gbr');assert.equal(color.range,'pc');assert.equal(color.transfer,'bt709');assert.equal(color.primaries,'smpte170m');assert.deepEqual(color.assumptions,[]);assert.equal(a.normalization.color.transfer,'bt709');assert(a.normalization.color.assumptions.length>0);
  const decode=p=>execFileSync('ffmpeg',['-v','error','-i',p,'-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','-'],{maxBuffer:32e6});const orig=decode(input),edited=decode(a.path),size=320*180*3;assert.equal(a.normalization.frameCount,30);assert.equal(a.normalization.outputToOriginalFrame[10],9);
  for(let i=0;i<30;i++){let j=a.normalization.outputToOriginalFrame[i];assert.deepEqual(edited.subarray(i*size,(i+1)*size),orig.subarray(j*size,(j+1)*size));}
  assert.equal(fileHash(input),before);assert.equal((await prepareMedia(input,options)).cached,true);
  const e={fps:{num:30,den:1},frameCount:30,normalization:a.normalization};assert.deepEqual(resolveSourceRange({unit:'original_frames',start:10,end:15},e,{}),{start:11,end:16,trimInTick:44000,trimOutTick:64000});
  assert.equal(resolveSourceRange({unit:'seconds',start:'0.341',end:'0.61'},e,{}).start,11);
  const receipt=path.join(path.dirname(a.path),'receipt.json'),r=JSON.parse(fs.readFileSync(receipt));r.normalization.outputToOriginalFrame[5]=0;fs.writeFileSync(receipt,JSON.stringify(r));await assert.rejects(prepareMedia(input,options),/RECEIPT_CHANGED/);
 }
});

test('Normalization preserves delayed audio and its elapsed time, without stretching speech',async t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'eme-phone-audio-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));const src=path.join(d,'offset.mkv');
 execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:r=30:d=1','-itsoffset','0.2','-f','lavfi','-i','sine=frequency=1000:sample_rate=48000:duration=0.7','-vf','select=not(eq(n\\,10))','-fps_mode','vfr','-c:v','ffv1','-c:a','pcm_s16le',src]);
 const r=await prepareMedia(src,{root:d});assert.equal(r.normalized,true);const b=execFileSync('ffmpeg',['-v','error','-i',r.audioPath,'-ac','1','-f','f32le','-']);const samples=new Float32Array(b.buffer,b.byteOffset,b.length/4);
 assert.equal(samples.length,48000);assert.ok(samples.slice(0,9500).every(n=>n===0));assert.ok(Math.max(...samples.slice(10000,11000))>.08);assert.ok(Math.max(...samples.slice(44000,45000))<.001);
});

test('Rotation alone does not introduce repeats from millisecond-quantized CFR timestamps',async t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'eme-rotate-cfr-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));const src=path.join(d,'cfr.mp4'),input=path.join(d,'rotated.mp4');
 execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=320x180:r=30:d=1','-video_track_timescale','1000',src]);execFileSync('ffmpeg',['-v','error','-display_rotation','90','-i',src,'-c','copy','-video_track_timescale','1000',input]);
 const a=await prepareMedia(input,{root:d});assert.equal(a.normalization.original.variableFrameRate,false);assert.deepEqual(a.normalization.outputToOriginalFrame,Array.from({length:30},(_,i)=>i));
 const range=resolveSourceRange({unit:'original_frames',start:2,end:10},{fps:{num:30,den:1},frameCount:30,normalization:a.normalization},{});assert.equal(range.start,2);assert.equal(range.end,10);
});

test('phone normalization does not silently discard video alpha or high-bit-depth samples',async t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'eme-phone-format-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 for(const [format,message] of [['yuva444p',/ALPHA_VIDEO_UNSUPPORTED/],['gbrp16le',/HDR_REQUIRES_COLOR_PIPELINE/]]){
  const src=path.join(d,format+'.mkv');execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=96x64:r=30:d=0.4','-vf',`select=not(eq(n\\,5)),format=${format}`,'-fps_mode','vfr','-c:v','ffv1',src]);const original=fileHash(src);
  await assert.rejects(prepareMedia(src,{root:d}),message);assert.equal(fileHash(src),original);assert(!fs.existsSync(path.join(d,'aligned-audio.wav')));
 }
});
