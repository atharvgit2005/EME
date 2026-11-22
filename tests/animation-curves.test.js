const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),{spawnSync}=require('node:child_process');
const C=require('../src/engine/animation-curves');
const {OperationExecutor:E}=require('../src/engine/operations');
const {CanonicalNativeAdapter:Native}=require('../src/renderers/canonical-native');
const {digest}=require('../src/creative/execution-record');
const cubic='cubic-bezier(0.18,0.82,0.75,0.12)';
function keys(easing=cubic){return [{offsetTick:0,value:-55,easing:'linear'},{offsetTick:240000,value:55,easing},{offsetTick:360000,value:0,easing:'easeInOut'}];}
function apply(p,type,params){const r=E.execute(p,{type,params});assert(r.success,r.error);return r.project;}
test('curve contract validates controls and domains and applies destination easing',()=>{
 for(const e of ['linear','hold','easeIn','easeOut','easeInOut','power2.out','power3.out',cubic,'cubic-bezier(0,0,1,1)'])assert(C.validateEasing(e));
 for(const e of ['cubic-bezier(2,0,1,1)','cubic-bezier( ,0,1,1)','cubic-bezier(NaN,0,1,1)','alert(1)','easeWhatever'])assert(!C.validateEasing(e));
 assert.equal(C.evaluateChannel(keys('hold'),239999),-55);assert.equal(C.evaluateChannel(keys('hold'),240000),55);
 assert.equal(C.ease('easeIn',.5),.125);assert.equal(C.ease('power2.out',.5),.875);
 assert.throws(()=>C.validateKeyframes([{offsetTick:0,value:1,easing:cubic,easingDomain:[.8,.2]}],120000));
 assert.throws(()=>C.validateKeyframes([{offsetTick:0,value:1,easing:cubic},{offsetTick:0,value:2,easing:cubic}],120000));
});
test('sliced cubic and hold curves retain exact continuous-time motion and repeated slice domains',()=>{
 for(const easing of [cubic,'easeIn','easeOut','easeInOut','power3.out','hold']){
  const k=keys(easing),a=C.sliceChannel(k,48000,240000),b=C.sliceChannel(a,12000,120000);
  for(let t=0;t<=240000;t+=1379)assert(Math.abs(C.evaluateChannel(a,t)-C.evaluateChannel(k,t+48000))<1e-8,easing+' '+t);
  for(let t=0;t<=120000;t+=997)assert(Math.abs(C.evaluateChannel(b,t)-C.evaluateChannel(k,t+60000))<1e-8,easing+' repeat '+t);
 }
});
test('browser UMD evaluates the identical curve values for random seek order',()=>{
 const context={};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/engine/animation-curves.js'),'utf8'),context);
 for(const time of [300000,1000,240000,40000,0,360000,120000])assert.equal(context.emeAnimationCurves.evaluateChannel(keys(),time),C.evaluateChannel(keys(),time));
});
test('core trim and split preserve custom curve domains, masks and reorder protect immutable layers',()=>{
 let p=apply({},'create_project',{id:'curve-core',width:320,height:180,durationTicks:600000});p=apply(p,'add_track',{id:'v',kind:'visual',zIndex:0});p=apply(p,'add_track',{id:'other',kind:'visual',zIndex:1});
 p=apply(p,'insert_clip',{id:'title',trackId:'v',type:'text',startTick:120000,durationTicks:360000,typography:{text:'CURVE',fontSize:24}});p=apply(p,'animate_property',{clipId:'title',property:'transform.x',keyframes:keys()});
 const sliced=apply(p,'split_clip',{clipId:'title',splitTick:240000,newClipId:'right'});
 for(let t=0;t<240000;t+=3333)assert(Math.abs(C.evaluateChannel(sliced.animations.find(a=>a.clipId==='right').keyframes,t)-C.evaluateChannel(keys(),t+120000))<1e-8);
 const mask={shape:'ellipse',cx:.5,cy:.5,width:.7,height:.7,feather:.1,invert:false};
 let m=apply(p,'set_layer_mask',{clipId:'title',mask});assert.deepEqual(m.clips[0].properties.layer_mask,mask);m=apply(m,'remove_layer_mask',{clipId:'title'});assert(!m.clips[0].properties.layer_mask);
 p.clips[0].metadata={protected:true};assert.equal(E.execute(p,{type:'set_layer_mask',params:{clipId:'title',mask}}).errorCode,'PROTECTED_CLIP');
 assert.equal(E.execute(p,{type:'reorder_tracks',params:{trackOrders:[{trackId:'v',zIndex:1},{trackId:'other',zIndex:0}]}}).errorCode,'PROTECTED_CLIP');
 assert.equal(E.execute(p,{type:'reorder_tracks',params:{trackOrders:[{trackId:'other',zIndex:0},{trackId:'other',zIndex:1}]}}).success,false);
});
for(const fps of [{numerator:30,denominator:1},{numerator:30000,denominator:1001}])test(`actual native curves match shared preview evaluator at every frame (${fps.numerator}/${fps.denominator})`,t=>{
 const base=process.env.EME_CURVE_ARTIFACT_ROOT||os.tmpdir();fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'eme-native-curves-'));if(!process.env.EME_CURVE_ARTIFACT_ROOT)t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const step=120000*fps.denominator/fps.numerator,durationTicks=Math.round(120*step);
 let p=apply({},'create_project',{id:'curve-render',width:320,height:180,fps,durationTicks,backgroundColor:'#000000'});p=apply(p,'add_track',{id:'v',kind:'visual',zIndex:1});
 p=apply(p,'insert_clip',{id:'title',trackId:'v',type:'text',startTick:0,durationTicks,typography:{text:'CURVE',fontSize:24,color:'#ffffff'}});
 const k=[{offsetTick:0,value:-55,easing:'linear'},{offsetTick:Math.round(60*step),value:55,easing:cubic},{offsetTick:Math.round(90*step),value:0,easing:'hold'},{offsetTick:durationTicks,value:40,easing:'easeInOut'}];
 const samples=[];
 for(const property of ['transform.x','transform.opacity']){
  const channel=property==='transform.x'?k:k.map(x=>({...x,value:.2+(x.value+55)/110*.8}));
  const q=apply(p,'animate_property',{clipId:'title',property,keyframes:channel}),dir=path.join(root,property.split('.')[1]);fs.mkdirSync(dir);const outputPath=path.join(dir,'final.mp4');Native.render({snapshot:{project:q,assets:[],provenance:{snapshot_sha256:digest(q)}},stagingDir:dir,outputPath});
  const d=spawnSync('ffmpeg',['-v','error','-i',outputPath,'-f','rawvideo','-pix_fmt','rgb24','-'],{maxBuffer:30e6});assert.equal(d.status,0,String(d.stderr));const size=320*180*3;assert.equal(d.stdout.length/size,120);
  let center=null,maxError=0;
  for(let n=0;n<120;n++){
   const expected=C.evaluateChannel(channel,Math.round(n*step));const bytes=d.stdout.subarray(n*size,(n+1)*size);let count=0,sum=0,peak=0;
   for(let i=0;i<bytes.length;i+=3){peak=Math.max(peak,bytes[i]);if(bytes[i]>200&&bytes[i+1]>200&&bytes[i+2]>200){count++;sum+=(i/3)%320;}}
   let error;
   if(property==='transform.x'){assert(count>20);const x=sum/count;if(center===null)center=x-expected;error=Math.abs(x-center-expected);assert(error<2.5,`frame ${n}, x error ${error}`);}
   else{error=Math.abs(peak-expected*255);assert(error<7,`frame ${n}, opacity error ${error} (${peak} vs ${expected*255})`);}
   maxError=Math.max(error,maxError);
  }
  samples.push({property,outputPath,frames:120,maxError,units:property==='transform.x'?'pixels including chroma sampling':'RGB code values including H264 compression'});
 }
 fs.writeFileSync(path.join(root,'validation.json'),JSON.stringify({fps,passed:true,samples},null,2));
});
test('actual curved render continues through trim and split without restarting easing',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'eme-curved-retiming-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let p=apply({},'create_project',{id:'curved-retiming',width:320,height:180,fps:{numerator:30,denominator:1},durationTicks:600000,backgroundColor:'#000000'});p=apply(p,'add_track',{id:'v',kind:'visual',zIndex:0});p=apply(p,'insert_clip',{id:'title',type:'text',trackId:'v',startTick:120000,durationTicks:360000,typography:{text:'CURVE',fontSize:24,color:'#ffffff'}});
 p=apply(p,'animate_property',{clipId:'title',property:'transform.x',keyframes:keys('cubic-bezier(0.42,0,0.58,1)')});
 function render(project,name){const dir=path.join(root,name);fs.mkdirSync(dir);const file=path.join(dir,'out.mp4');Native.render({snapshot:{project,assets:[],provenance:{snapshot_sha256:digest(project)}},stagingDir:dir,outputPath:file});const d=spawnSync('ffmpeg',['-v','error','-i',file,'-f','rawvideo','-pix_fmt','rgb24','-'],{maxBuffer:30e6});assert.equal(d.status,0,String(d.stderr));return d.stdout;}
 const reference=render(p,'baseline'),size=320*180*3;
 for(const [name,q] of [['trim',apply(p,'trim_clip',{clipId:'title',newStartTick:240000,newDurationTicks:240000})],['split',apply(p,'split_clip',{clipId:'title',splitTick:240000,newClipId:'right'})]]){
  const raw=render(q,name);assert.equal(raw.length,reference.length);
  for(let frame=60;frame<120;frame++){
   let a=0,b=0,na=0,nb=0;
   for(let i=frame*size;i<(frame+1)*size;i+=3){if(reference[i]>200&&reference[i+1]>200&&reference[i+2]>200){na++;a+=(i/3)%320;}if(raw[i]>200&&raw[i+1]>200&&raw[i+2]>200){nb++;b+=(i/3)%320;}}
   assert(na>20&&nb>20);assert(Math.abs(a/na-b/nb)<.6,`${name} frame ${frame}: ${a/na} vs ${b/nb}`);
  }
 }
});
