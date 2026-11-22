const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {planTracking,cropCommands}=require('../src/portrait/tracking');
const {OperationExecutor:E}=require('../src/engine/operations'),{CanonicalNativeAdapter}=require('../src/renderers/canonical-native'),{digest}=require('../src/creative/execution-record'),{fileHash}=require('../src/scene/service');
const observations=Array.from({length:90},(_,i)=>({frame:i,left:200+i,right:400+i,headTop:50,shoulderY:220,confidence:.9,face:{eyeCenter:[300+i,120]}}));
test('Moving torso stays balanced; eye line stays stable without inventing missing face measurements',()=>{
 const p=planTracking({width:800,height:600,target:[270,480],observations,interval:[0,90],eyeLine:true,zoom:1.4});
 assert.equal(p.rows.length,90);assert.ok(p.rows[89].x-p.rows[0].x>80);assert.ok(p.metrics.maxShoulderImbalanceRatio<.05);assert.ok(p.metrics.maxCropStepPixels<=2);
 assert.throws(()=>planTracking({width:800,height:600,target:[270,480],observations:observations.map((r,i)=>i===40?{...r,face:null}:r),interval:[0,90],eyeLine:true}),/DENSE_FACE/);
 assert.throws(()=>planTracking({width:800,height:600,target:[270,480],observations:observations.filter(r=>r.frame!==40),interval:[0,90]}),/DENSE_BODY/);
});
test('Dynamic native crop uses selected source-frame coordinates at 30 to 15fps, without a one-frame lag',t=>{
 const d=fs.mkdtempSync(path.join(os.tmpdir(),'eme-moving-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));const src=path.join(d,'counter.mkv');
 execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','nullsrc=s=540x480:r=30,geq=lum=16+X/3+N*2:cb=128:cr=128','-frames:v','12','-c:v','ffv1',src]);
 const sha=fileHash(src);let p=E.execute({},{type:'create_project',params:{id:'moving',canvas:{width:270,height:480},timebase:{fps:{numerator:15,denominator:1},durationTicks:40000}}}).project;
 for(const op of [{type:'add_asset',params:{id:'s',type:'video',src,sha256:sha}},{type:'add_track',params:{id:'v',kind:'visual'}},{type:'insert_clip',params:{id:'v',trackId:'v',type:'video',startTick:0,durationTicks:40000,source:{assetId:'s',trimInTick:4000,trimOutTick:44000}}}]){const r=E.execute(p,op);assert.equal(r.success,true,r.error);p=r.project;}
 const track={source_sha256:sha,frames:Array.from({length:12},(_,i)=>({frame:i,x:i*20,y:0,width:270,height:480}))};
 p.clips[0].properties={reframing:{crop_rect:{x:20,y:0,width:270,height:480},crop_track:track,source_frame_range:{start:1,end:11,fps:{num:30,den:1},source_sha256:sha}}};
 const stagingDir=path.join(d,'stage');fs.mkdirSync(stagingDir);const outputPath=path.join(d,'out.mp4');CanonicalNativeAdapter.render({snapshot:{project:p,assets:[{asset_id:'s',source_path:src,real_path:fs.realpathSync(src),sha256:sha}],provenance:{snapshot_sha256:digest(p)}},stagingDir,outputPath});
 const actual=execFileSync('ffmpeg',['-v','error','-i',outputPath,'-vf','scale=1:1','-pix_fmt','gray','-f','rawvideo','-']);assert.equal(actual.length,5);
 [1,3,5,7,9].forEach((f,i)=>{const expected=execFileSync('ffmpeg',['-v','error','-i',src,'-vf',`select=eq(n\\,${f}),crop=270:480:${f*20}:0,scale=1:1`,'-fps_mode','passthrough','-pix_fmt','gray','-f','rawvideo','-']);assert.ok(Math.abs(actual[i]-expected[0])<=3,`frame ${f}: ${actual[i]} != ${expected[0]}`);});
 assert.throws(()=>cropCommands({track:{...track,source_sha256:'bad'},sourceFrames:{start:1,end:11},sourceHash:sha,step:2,width:540,height:480,name:'p'}),/BINDING/);
});
