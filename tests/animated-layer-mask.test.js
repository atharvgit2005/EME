const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const Masks=require('../src/engine/layer-mask'),{OperationExecutor:E}=require('../src/engine/operations'),{CanonicalNativeAdapter:Native}=require('../src/renderers/canonical-native'),{digest}=require('../src/creative/execution-record');
const W=160,H=96,mask={shape:'ellipse',cx:.3,cy:.45,width:.4,height:.7,feather:.03,invert:false};
function ff(args){const r=spawnSync('ffmpeg',['-v','error',...args],{maxBuffer:40e6});assert.equal(r.status,0,String(r.stderr));return r.stdout;}
function apply(p,type,params){const r=E.execute(p,{type,params});assert(r.success,r.error);return r.project;}
function fixture(t,fps={numerator:30,denominator:1}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'eme-mask-animation-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const source=path.join(dir,'white.pam'),bytes=Buffer.alloc(W*H*4,255);for(let i=3;i<bytes.length;i+=4)bytes[i]=128;fs.writeFileSync(source,Buffer.concat([Buffer.from(`P7\nWIDTH ${W}\nHEIGHT ${H}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`),bytes]));const hash=crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex'),frame=120000*fps.denominator/fps.numerator;
 let p=apply({},'create_project',{id:'animated-masks',width:W,height:H,fps,durationTicks:60*frame,backgroundColor:'#000000'});
 p=apply(p,'add_asset',{id:'white',type:'image',src:source,sha256:hash});p=apply(p,'add_track',{id:'layer',kind:'visual',zIndex:0});p=apply(p,'insert_clip',{id:'layer',trackId:'layer',type:'graphic',startTick:5*frame,durationTicks:45*frame,source:{assetId:'white'},transform:{opacity:.75}});p=apply(p,'set_layer_mask',{clipId:'layer',mask});
 for(const [field,a,b]of[['cx',.3,.7],['cy',.45,.55],['width',.4,.75],['height',.7,.4],['feather',.03,.08]])p=apply(p,'animate_property',{clipId:'layer',property:'properties.layer_mask.'+field,keyframes:[{offsetTick:0,value:a,easing:'linear'},{offsetTick:45*frame,value:b,easing:'cubic-bezier(0.42,0,0.58,1)'}]});
 let renderCount=0;function render(project){const stagingDir=path.join(dir,'render-'+renderCount++);fs.mkdirSync(stagingDir);const outputPath=path.join(stagingDir,'final.mp4');Native.render({snapshot:{project,assets:[{asset_id:'white',source_path:source,real_path:fs.realpathSync(source),sha256:hash}],provenance:{snapshot_sha256:digest(project)}},stagingDir,outputPath});return{outputPath,raw:ff(['-i',outputPath,'-f','rawvideo','-pix_fmt','rgb24','-']),stagingDir};}
 return{p,dir,frame,render};
}
test('animated masks reject missing masks, invalid geometry, overshoot, locks and clean channels on removal',t=>{
 const {p}=fixture(t),original=structuredClone(p),params={clipId:'layer',property:'properties.layer_mask.width',keyframes:[{offsetTick:0,value:0,easing:'linear'}]};assert.equal(E.execute(p,{type:'animate_property',params}).success,false);assert.deepEqual(p,original);
 params.property='properties.layer_mask.shape';params.keyframes[0].value=1;assert.equal(E.execute(p,{type:'animate_property',params}).success,false);
 params.property='properties.layer_mask.width';params.keyframes[0].value=.5;params.keyframes[0].easing='spring';assert.equal(E.execute(p,{type:'animate_property',params}).success,false);
 const removed=apply(p,'remove_layer_mask',{clipId:'layer'});assert.equal(removed.animations.length,0);assert.equal(removed.clips[0].properties.layer_mask,undefined);params.keyframes[0].easing='linear';assert.equal(E.execute(removed,{type:'animate_property',params}).success,false);
 for(const kind of ['locked','protected']){const q=structuredClone(p);if(kind==='locked')q.tracks[0].locked=true;else q.clips[0].metadata={protected:true};assert.equal(E.execute(q,{type:'update_keyframe',params:{clipId:'layer',property:'properties.layer_mask.cx',offsetTick:0,value:.5}}).success,false);}
});
for(const fps of [{numerator:30,denominator:1},{numerator:30000,denominator:1001}])test(`actual rendered animated masks match shared geometry and multiply existing alpha at ${fps.numerator}/${fps.denominator}`,t=>{
 const {p,frame,render}=fixture(t,fps),r=render(p),size=W*H*3;assert.equal(r.raw.length,60*size);const checks=[];
 for(let n=5;n<50;n++){
  const evaluated=Masks.evaluateMask(mask,p.animations,'layer',Math.round(n*frame)-p.clips[0].startTick),alpha=Masks.rasterizeAlpha(evaluated,W,H);let sum=0;
  for(let i=0;i<W*H;i++){const expected=alpha[i]*128/255*.75;for(let c=0;c<3;c++)sum+=Math.abs(r.raw[n*size+i*3+c]-expected);}
  const mae=sum/size;assert(mae<2,`frame${n} mask alpha mismatch ${mae}`);checks.push({frame:n,meanRGBError:mae});
 }
 for(const n of [0,4,50,59]){const frameBytes=r.raw.subarray(n*size,(n+1)*size),mean=frameBytes.reduce((a,b)=>a+b,0)/size;assert(mean<.25&&Math.max(...frameBytes)<8,`Mask leaked beyond interval at ${n}: mean ${mean}`);}
 const artifacts=path.resolve('research/eme-layers-masks-v36/mask-validation');fs.mkdirSync(artifacts,{recursive:true});const name=`mask-${fps.numerator}-${fps.denominator}`;fs.copyFileSync(r.outputPath,path.join(artifacts,name+'.mp4'));fs.writeFileSync(path.join(artifacts,name+'.json'),JSON.stringify({passed:true,fps,checks},null,2));
});
test('actual animated-mask pixels survive curve trims and splits without resetting timing',t=>{
 const {p,frame,render}=fixture(t),baseline=render(p).raw,size=W*H*3;
 for(const [name,q,first]of[
  ['trim',apply(p,'trim_clip',{clipId:'layer',newStartTick:15*frame,newDurationTicks:35*frame}),15],
  ['split',apply(p,'split_clip',{clipId:'layer',splitTick:30*frame,newClipId:'right'}),5]
 ]){const raw=render(q).raw;assert.equal(raw.length,baseline.length);for(let n=first;n<50;n++){let sum=0;for(let i=n*size;i<(n+1)*size;i++)sum+=Math.abs(raw[i]-baseline[i]);assert(sum/size<.65,`${name} changed mask at${n}: ${sum/size}`);}}
});
test('native validates externally supplied mask channels even when operations are bypassed',t=>{
 const {p,render}=fixture(t),q=structuredClone(p);delete q.clips[0].properties.layer_mask;assert.throws(()=>render(q),/MASK_NOT_FOUND/);
 const bad=structuredClone(p);bad.animations[0].keyframes[1].value=1.5;assert.throws(()=>render(bad),/INVALID_LAYER_MASK/);
});
test('hold mask jumps at its destination key, inversion persists and mask scales with its layer',t=>{
 const {p,frame,render}=fixture(t);p.animations=[];p.clips[0].transform={scaleX:.75,scaleY:.75,opacity:.75};p.clips[0].properties.layer_mask={shape:'rectangle',cx:.25,cy:.5,width:.3,height:.8,feather:0,invert:true};
 const q=apply(p,'animate_property',{clipId:'layer',property:'properties.layer_mask.cx',keyframes:[{offsetTick:0,value:.25,easing:'linear'},{offsetTick:20*frame,value:.75,easing:'hold'},{offsetTick:45*frame,value:.75,easing:'linear'}]}),r=render(q),size=W*H*3,pixel=(n,x)=>r.raw[n*size+(48*W+x)*3];
 for(const n of [5,10,24]){assert(pixel(n,50)<8,'Initial inverted hole moved before hold boundary');assert(pixel(n,110)>85);assert(pixel(n,30)>85,'Mask was applied after scaling instead of in layer coordinates');}
 for(const n of [25,35,49]){assert(pixel(n,110)<8,'Destination hold mask did not appear at exact key');assert(pixel(n,50)>85);}
});
test('model tool plans can create, revise and remove mask channels without altering the source project',t=>{
 const {executeToolPlan,toolContext}=require('../src/creative/tool-plan'),{p,frame}=fixture(t),original=structuredClone(p);
 const operations=[{type:'update_keyframe',params:{clipId:'layer',property:'properties.layer_mask.cx',offsetTick:0,value:.4,easing:'linear'}},{type:'animate_property',params:{clipId:'layer',property:'properties.layer_mask.feather',keyframes:[{offsetTick:0,value:.01,easing:'linear'},{offsetTick:45*frame,value:.1,easing:'easeInOut'}]}}];
 const plan={schema_version:'eme.tool-plan.v1',project_id:p.id,base_revision:p.revision,decision:'edit',operations,reason:null},r=executeToolPlan(p,plan);assert(r.success,r.error);assert.deepEqual(p,original);assert.equal(r.project.animations.find(a=>a.property==='properties.layer_mask.cx').keyframes[0].value,.4);assert(toolContext(p).animation_context.properties.includes('properties.layer_mask.feather'));
 const remove={...plan,operations:[{type:'remove_layer_mask',params:{clipId:'layer'}}]};const removed=executeToolPlan(p,remove);assert(removed.success,removed.error);assert.equal(removed.project.animations.length,0);
});
