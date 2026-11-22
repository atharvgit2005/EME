const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {previewGaze}=require('../src/portrait/gaze'),{fileHash,childOutput}=require('../src/scene/service');
test('Gaze requires explicit opt-in and explicit bounded correction, before any inference',async()=>{
 await assert.rejects(previewGaze({input:'/unused',output:'/unused'}),/OPT_IN/);
 await assert.rejects(previewGaze({enabled:true,input:'/unused',output:'/unused',angles:[20,0]}),/ANGLES/);
});
const runtime=path.resolve(__dirname,'../.eme/gaze-runtime'),python=path.join(runtime,'bin/python');
test('A zero-angle preview preserves every decoded pixel and frame without loading gaze weights',{skip:!fs.existsSync(python)},async t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'eme-gaze-zero-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));const src=path.join(d,'s.mkv'),out=path.join(d,'out.mkv');execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x90:r=30:d=0.3','-c:v','ffv1',src]);
 const evidence={sourceSha256:fileHash(src),status:'complete',variableFrameRate:false,frameCount:9,fps:{num:30,den:1},width:160,height:90,subjects:{},defaultSubjectId:null};
 const r=JSON.parse(await childOutput(python,[path.resolve(__dirname,'../src/portrait/gaze.py')],{input:{enabled:true,path:src,output:out,angles:[0,0],weights:'/deliberately-not-used',evidence},timeoutMs:60000}));assert.equal(r.frameCount,9);assert.equal(r.correctedFrames,0);assert.equal(r.training,false);const decode=p=>execFileSync('ffmpeg',['-v','error','-i',p,'-fps_mode','passthrough','-pix_fmt','bgr24','-f','rawvideo','-']);assert.deepEqual(decode(src),decode(out));
});
