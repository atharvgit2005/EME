const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {OperationExecutor:E}=require('../src/engine/operations');
const {CanonicalNativeAdapter:N}=require('../src/renderers/canonical-native');
const C=require('../src/engine/animation-curves');
const {digest}=require('../src/creative/execution-record');
const {directEditOperations}=require('../src/studio/direct-edits');
const {HyperFramesCapabilities:H}=require('../src/renderers/hyperframes/capabilities');
const apply=(p,type,params)=>{const r=E.execute(p,{type,params});assert(r.success,r.error);return r.project;};
function fixture(fps={numerator:30,denominator:1}){const step=120000*fps.denominator/fps.numerator;let p=apply({},'create_project',{id:'transforms',width:320,height:180,fps,durationTicks:Math.round(90*step),backgroundColor:'#000000'});p.canvas.backgroundColor='#000000';p=apply(p,'add_track',{id:'v',kind:'visual',zIndex:0});return apply(p,'insert_clip',{id:'title',type:'text',trackId:'v',startTick:Math.round(7*step),durationTicks:Math.round(75*step),typography:{text:'MOTION',fontSize:40,color:'#ffffff'}});}
function addMotion(p){const duration=p.clips[0].durationTicks;for(const [property,from,to,easing]of[['scale',.65,1.1,'easeInOut'],['scaleX',.8,1.25,'cubic-bezier(0.2,0.8,0.8,0.2)'],['scaleY',1.2,.7,'linear'],['rotation',-30,42,'easeOut']])p=apply(p,'animate_property',{clipId:'title',property:'transform.'+property,keyframes:[{offsetTick:0,value:from,easing:'linear'},{offsetTick:duration,value:to,easing}]});return p;}
function render(p,root,name){const stagingDir=path.join(root,name);fs.mkdirSync(stagingDir);const outputPath=path.join(stagingDir,'final.mp4');
 // A solid asymmetric-aspect patch gives an independent geometric ruler,
 // without small-font hinting/antialiasing changing its mass as it scales.
 p=structuredClone(p);const bytes=Buffer.alloc(320*180*4);for(let y=70;y<110;y++)for(let x=90;x<230;x++){const at=(y*320+x)*4;bytes.fill(255,at,at+4);}const source=path.join(stagingDir,'patch.pam');fs.writeFileSync(source,Buffer.concat([Buffer.from('P7\nWIDTH 320\nHEIGHT 180\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n'),bytes]));const hash=crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex');p=apply(p,'add_asset',{id:'patch',type:'image',src:source,sha256:hash});for(const c of p.clips){c.type='graphic';c.source={assetId:'patch'};delete c.typography;}
 N.render({snapshot:{project:p,assets:[{asset_id:'patch',source_path:source,real_path:fs.realpathSync(source),sha256:hash}],provenance:{snapshot_sha256:digest(p)}},stagingDir,outputPath});const d=spawnSync('ffmpeg',['-v','error','-i',outputPath,'-f','rawvideo','-pix_fmt','rgb24','-'],{maxBuffer:40e6});assert.equal(d.status,0,String(d.stderr));assert.equal(d.stdout.length,90*320*180*3);return {bytes:d.stdout,outputPath};}
function moments(bytes,frame){let mass=0,x=0,y=0,xx=0,yy=0,xy=0;const size=320*180*3;for(let i=frame*size;i<(frame+1)*size;i+=3){const w=(bytes[i]+bytes[i+1]+bytes[i+2])/765;if(w<.08)continue;const px=(i/3)%320,py=Math.floor((i-frame*size)/960);mass+=w;x+=w*px;y+=w*py;xx+=w*px*px;yy+=w*py*py;xy+=w*px*py;}assert(mass>10,'visible shape');x/=mass;y/=mass;return {mass,x,y,xx:xx/mass-x*x,yy:yy/mass-y*y,xy:xy/mass-x*y};}
function root(t){const base=process.env.EME_TRANSFORM_ARTIFACT_ROOT||os.tmpdir();fs.mkdirSync(base,{recursive:true});const dir=fs.mkdtempSync(path.join(base,'transforms-'));if(!process.env.EME_TRANSFORM_ARTIFACT_ROOT)t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;}
for(const fps of [{numerator:30,denominator:1},{numerator:30000,denominator:1001}])test(`rendered scale axes, uniform multiplier and rotation follow independent shape geometry at ${fps.numerator}/${fps.denominator}`,t=>{
 const dir=root(t),p=fixture(fps),q=addMotion(p),base=render(p,dir,'static'),animated=render(q,dir,'animated'),m=moments(base.bytes,10),step=120000*fps.denominator/fps.numerator;let maxCovError=0,maxCenterError=0;
 for(let frame=7;frame<82;frame++){
  const tick=Math.round(frame*step)-p.clips[0].startTick,get=prop=>C.evaluateChannel(q.animations.find(a=>a.property==='transform.'+prop).keyframes,tick);
  const sx=get('scaleX')*get('scale'),sy=get('scaleY')*get('scale'),angle=get('rotation')*Math.PI/180,co=Math.cos(angle),si=Math.sin(angle);
  const xx=m.xx*sx*sx,yy=m.yy*sy*sy,xy=m.xy*sx*sy,expected={xx:co*co*xx+si*si*yy-2*co*si*xy,yy:si*si*xx+co*co*yy+2*co*si*xy,xy:co*si*(xx-yy)+(co*co-si*si)*xy};
  const actual=moments(animated.bytes,frame),norm=expected.xx+expected.yy,covError=Math.max(...['xx','yy','xy'].map(k=>Math.abs(actual[k]-expected[k])/norm));
  const dx=(m.x-159.5)*sx,dy=(m.y-89.5)*sy,centerError=Math.hypot(actual.x-(159.5+co*dx-si*dy),actual.y-(89.5+si*dx+co*dy));
  assert(covError<.045,`frame ${frame}: covariance relative error ${covError}`);assert(centerError<3,`frame ${frame}: center error ${centerError}`);maxCovError=Math.max(maxCovError,covError);maxCenterError=Math.max(maxCenterError,centerError);
 }
 fs.writeFileSync(path.join(dir,'validation.json'),JSON.stringify({passed:true,fps,frames:75,maxCovError,maxCenterError,render:animated.outputPath},null,2));
});
test('trim and split preserve actual scale and rotation frames, including nonlinear curve domains',t=>{
 const dir=root(t),p=addMotion(fixture()),baseline=render(p,dir,'baseline');
 for(const[name,q]of[['trim',apply(p,'trim_clip',{clipId:'title',newStartTick:148000,newDurationTicks:180000})],['split',apply(p,'split_clip',{clipId:'title',splitTick:148000,newClipId:'right'})]]){
  const output=render(q,dir,name);for(let frame=37;frame<82;frame++){const a=moments(baseline.bytes,frame),b=moments(output.bytes,frame);assert(Math.hypot(a.x-b.x,a.y-b.y)<2,`${name} frame ${frame} center drift`);for(const key of ['xx','yy','xy'])assert(Math.abs(a[key]-b[key])/(a.xx+a.yy)<.03,`${name} frame ${frame} shape drift`);}
 }
});
test('manual scale and rotation edits reach core, reject invalid scales and preserve scene proofs',()=>{
 let p=fixture();for(const [property,value]of[['scale',1.2],['scaleX',.8],['scaleY',1.1],['rotation',25]]){const plan=directEditOperations(p,{baseRevision:p.revision,action:'set_keyframe',clipId:'title',property:'transform.'+property,offsetTick:0,value});for(const op of plan.operations)p=apply(p,op.type,op.params);}
 assert.equal(p.animations.length,4);assert.equal(H.validate(p).supported,false);
 for(const value of [0,-1,NaN])assert.equal(E.execute(p,{type:'animate_property',params:{clipId:'title',property:'transform.scale',keyframes:[{offsetTick:0,value,easing:'linear'}]}}).success,false);
 for(const properties of [{face_safe:{required:true}},{subject_safe:{videoClipId:'video'}}]){const guarded=structuredClone(p);guarded.clips[0].properties=properties;assert.equal(E.execute(guarded,{type:'animate_property',params:{clipId:'title',property:'transform.rotation',keyframes:[{offsetTick:0,value:20,easing:'linear'}]}}).errorCode,'REVALIDATE_SAFE_LAYOUT_REQUIRED');}
});
