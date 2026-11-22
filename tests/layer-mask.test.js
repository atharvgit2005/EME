const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),vm=require('node:vm'),{spawnSync}=require('node:child_process');
const {validateMask,alphaAt,rasterizeAlpha,rasterizeMask}=require('../src/engine/layer-mask');
const {OperationExecutor:E}=require('../src/engine/operations');
const {CanonicalNativeAdapter}=require('../src/renderers/canonical-native');
const {HyperFramesCapabilities}=require('../src/renderers/hyperframes/capabilities');
const {digest}=require('../src/creative/execution-record');
const mask={shape:'rectangle',cx:.5,cy:.5,width:.5,height:.5,feather:0,invert:false};
test('mask validation rejects malformed geometry; browser and server share exact raster bytes',()=>{
 for(const m of [null,{}, {...mask,width:0},{...mask,width:Infinity},{...mask,feather:-1},{...mask,invert:1},{...mask,cx:2},{...mask,extra:1}])assert.throws(()=>validateMask(m));
 assert.equal(alphaAt(mask,50,50,100,100),1);assert.equal(alphaAt(mask,1,50,100,100),0);
 const feathered={...mask,feather:.1};assert.equal(alphaAt(feathered,25,50,100,100),.5);
 for(const shape of ['rectangle','ellipse']){
  const m={...feathered,shape},a=rasterizeAlpha(m,100,100),inv=rasterizeAlpha({...m,invert:true},100,100);
  for(let i=0;i<a.length;i++)assert(Math.abs(a[i]+inv[i]-255)<=1);
  const sandbox={};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/engine/layer-mask.js'),'utf8'),sandbox);
  assert.deepEqual(Array.from(sandbox.emeLayerMask.rasterizeMask(m,100,100)),Array.from(rasterizeMask(m,100,100)));
 }
 assert.throws(()=>rasterizeAlpha(mask,9000,9000),/CANVAS/);
});
function makeAsset(dir,id,rgb,alpha=255){const w=160,h=120,bytes=Buffer.alloc(w*h*4);for(let i=0;i<bytes.length;i+=4){bytes[i]=rgb[0];bytes[i+1]=rgb[1];bytes[i+2]=rgb[2];bytes[i+3]=alpha;}const file=path.join(dir,id+'.pam');fs.writeFileSync(file,Buffer.concat([Buffer.from(`P7\nWIDTH ${w}\nHEIGHT ${h}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`),bytes]));return{id,type:'image',src:file,sha256:crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')};}
function project(assets,m,alpha){let p={};function op(type,params){const r=E.execute(p,{type,params});assert.equal(r.success,true,r.error);p=r.project;}op('create_project',{id:'mask-render',width:160,height:120,fps:{numerator:15,denominator:1},durationTicks:48000});for(const a of assets)op('add_asset',a);for(const[id,zIndex]of[['lower',0],['upper',1]])op('add_track',{id,kind:'visual',zIndex});op('insert_clip',{id:'lower',trackId:'lower',type:'graphic',startTick:0,durationTicks:48000,source:{assetId:assets[0].id}});op('insert_clip',{id:'upper',trackId:'upper',type:'graphic',startTick:0,durationTicks:48000,source:{assetId:assets[1].id},properties:{layer_mask:m},transform:{opacity:alpha}});return p;}
function render(dir,p,assets){const stage=path.join(dir,'stage');fs.mkdirSync(stage);const outputPath=path.join(dir,'final.mp4');const snapshot={project:p,assets:assets.map(a=>({asset_id:a.id,source_path:a.src,real_path:fs.realpathSync(a.src),sha256:a.sha256})),provenance:{snapshot_sha256:digest(p)}};CanonicalNativeAdapter.render({snapshot,stagingDir:stage,outputPath});const raw=spawnSync('ffmpeg',['-v','error','-i',outputPath,'-f','rawvideo','-pix_fmt','rgb24','-'],{maxBuffer:5e6});assert.equal(raw.status,0,String(raw.stderr));return{raw:raw.stdout,outputPath};}
test('actual native masks reveal the lower layer, preserve alpha, feather and invert at every rendered frame',t=>{
 const evidence=process.env.EME_MASK_EVIDENCE;const base=evidence?fs.mkdtempSync(path.join(path.resolve(evidence),'run-')):fs.mkdtempSync(path.join(os.tmpdir(),'eme-masks-'));
 if(!evidence)t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const summary=[];
 const cases=[['rectangle',mask,255,1],['ellipse',{...mask,shape:'ellipse'},255,1],['inverted',{...mask,shape:'ellipse',invert:true},255,1],['feathered',{...mask,shape:'ellipse',feather:.08},255,1],['alpha-preserved',{...mask,feather:.05},128,.5],['translated',{...mask,shape:'ellipse'},255,1,16,8],['video',{...mask,shape:'ellipse',feather:.08},255,1]];
 for(const[name,m,alpha,opacity,dx=0,dy=0]of cases){
  const dir=path.join(base,name);fs.mkdirSync(dir);const assets=[makeAsset(dir,'blue',[0,0,255]),makeAsset(dir,'red',[255,0,0],alpha)];if(name==='video'){const file=path.join(dir,'source.mkv');const made=spawnSync('ffmpeg',['-v','error','-f','lavfi','-i','color=red:s=160x120:r=15:d=0.4','-c:v','ffv1',file]);assert.equal(made.status,0,String(made.stderr));assets[1]={id:'red',type:'video',src:file,sha256:crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')};}const p=project(assets,m,opacity);p.clips[1].transform.x=dx;p.clips[1].transform.y=dy;if(name==='video'){p.clips[1].type='video';p.clips[1].source.trimInTick=0;p.clips[1].source.trimOutTick=48000;}const{raw,outputPath}=render(dir,p,assets);const size=160*120*3;assert.equal(raw.length,6*size);
  const coverage=rasterizeAlpha(m,160,120);let error=0,maxFrameMAE=0;
  for(let frame=0;frame<6;frame++){let total=0;for(let i=0;i<coverage.length;i++){const x=i%160,y=Math.floor(i/160);const shifted=dx||dy?(x-dx>=0&&x-dx<160&&y-dy>=0&&y-dy<120?Math.round(alphaAt(m,x-dx+.5,y-dy+.5,160,120)*255):0):coverage[i];const a=shifted/255*alpha/255*opacity;const expected=[255*a,0,255*(1-a)];for(let c=0;c<3;c++)total+=Math.abs(raw[frame*size+i*3+c]-expected[c]);}const mae=total/size;maxFrameMAE=Math.max(mae,maxFrameMAE);error+=mae;assert(mae<4,`${name}: frame ${frame} RGB MAE ${mae}`);}
  const center=(60*160+80)*3,outside=(5*160+5)*3;
  if(name==='alpha-preserved')assert(raw[center]>55&&raw[center]<75&&raw[center+2]>180,`existing alpha should multiply: ${raw.subarray(center,center+3)}`);
  else if(!m.invert)assert(raw[outside+2]>240,'outside mask should show blue lower layer');
  summary.push({name,frames:6,outputPath,maxFrameMeanAbsoluteRGBError:maxFrameMAE,meanAbsoluteRGBError:error/6});
  assert.equal(HyperFramesCapabilities.validate(p).supported,false,'unimplemented backend must reject masks');
 }
 if(evidence)fs.writeFileSync(path.join(base,'summary.json'),JSON.stringify({passed:true,cases:summary},null,2));
});
test('native renderer rejects masks on evidence-bound title placement before asset staging use',()=>{
 const p={id:'unsafe-mask',schemaVersion:'1.0.0',revision:0,title:'Unsafe',canvas:{width:160,height:120},timebase:{ticksPerSecond:120000,fps:{numerator:30,denominator:1},durationTicks:120000,endpointConvention:'half-open'},assets:[],tracks:[{id:'t',name:'T',kind:'visual',zIndex:0}],clips:[{id:'title',type:'text',trackId:'t',startTick:0,durationTicks:120000,typography:{text:'Title'},properties:{layer_mask:mask,face_safe:{required:true}}}],animations:[]};
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'eme-mask-safe-'));
 try{assert.throws(()=>CanonicalNativeAdapter.render({snapshot:{project:p,assets:[],provenance:{snapshot_sha256:digest(p)}},stagingDir:dir,outputPath:path.join(dir,'out.mp4')}),/Masks require visual clips/);}finally{fs.rmSync(dir,{recursive:true,force:true});}
});
