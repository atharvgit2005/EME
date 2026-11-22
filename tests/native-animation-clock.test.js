const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {OperationExecutor:E}=require('../src/engine/operations');
const {CanonicalNativeAdapter}=require('../src/renderers/canonical-native');
const {digest}=require('../src/creative/execution-record');
test('native animation retains rendered position through trims and splits at fractional-second frames',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'eme-motion-clock-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const apply=(p,type,params)=>{const r=E.execute(p,{type,params});assert(r.success,r.error);return r.project;};
 let p=apply({},'create_project',{id:'clock',width:320,height:180,fps:{numerator:30,denominator:1},durationTicks:720000});
 p=apply(p,'add_track',{id:'titles',kind:'visual',zIndex:1});
 p=apply(p,'insert_clip',{id:'title',type:'text',trackId:'titles',startTick:120000,durationTicks:480000,typography:{text:'EME',fontSize:24,color:'#ffffff'}});
 p=apply(p,'animate_property',{clipId:'title',property:'transform.x',keyframes:[{offsetTick:0,value:-50,easing:'linear'},{offsetTick:240000,value:50,easing:'linear'},{offsetTick:480000,value:50,easing:'linear'}]});
 function render(project,name){const stagingDir=path.join(dir,name);fs.mkdirSync(stagingDir);const outputPath=path.join(stagingDir,'final.mp4');CanonicalNativeAdapter.render({snapshot:{project,assets:[],provenance:{snapshot_sha256:digest(project)}},stagingDir,outputPath});const r=spawnSync('ffmpeg',['-v','error','-i',outputPath,'-f','rawvideo','-pix_fmt','rgb24','-'],{maxBuffer:40e6});assert.equal(r.status,0,String(r.stderr));return r.stdout;}
 const baseline=render(p,'before'),size=320*180*3;
 for(const [name,changed] of [
   ['trim',apply(p,'trim_clip',{clipId:'title',newStartTick:240000,newDurationTicks:360000})],
   ['split',apply(p,'split_clip',{clipId:'title',splitTick:300000,newClipId:'right'})],
 ]){
   const bytes=render(changed,name);assert.equal(bytes.length,baseline.length);
   for(let frame=60;frame<150;frame++){
     let na=0,nb=0,xa=0,xb=0;
     for(let i=frame*size;i<(frame+1)*size;i+=3){
       if(baseline[i]>200&&baseline[i+1]>200&&baseline[i+2]>200){na++;xa+=(i/3)%320;}
       if(bytes[i]>200&&bytes[i+1]>200&&bytes[i+2]>200){nb++;xb+=(i/3)%320;}
     }
     assert(na>20&&nb>20,`${name}: missing title at frame ${frame}`);
     assert(Math.abs(xa/na-xb/nb)<.6,`${name}: shifted title at frame ${frame}: ${xa/na} vs ${xb/nb}`);
   }
 }
});
