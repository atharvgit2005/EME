const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const M=require('../src/engine/layer-mask');
const knot=(x,y)=>({x,y,in:{x,y},out:{x,y}});
const polygon=points=>({...base,points:points.map(([x,y])=>knot(x,y))});
const base={shape:'path',cx:.5,cy:.5,width:1,height:1,feather:0,invert:false,points:M.defaultPathPoints()};
function circle(){const k=.5522847498307936,r=.3;return {...base,points:[{x:.8,y:.5,in:{x:.8,y:.5-k*r},out:{x:.8,y:.5+k*r}},{x:.5,y:.8,in:{x:.5+k*r,y:.8},out:{x:.5-k*r,y:.8}},{x:.2,y:.5,in:{x:.2,y:.5+k*r},out:{x:.2,y:.5-k*r}},{x:.5,y:.2,in:{x:.5-k*r,y:.2},out:{x:.5+k*r,y:.2}}]};}
test('path contract rejects malformed or excessive knots and unsupported animation; clones every coordinate',()=>{
 for(const points of [null,[],[knot(0,0),knot(1,1)],Array.from({length:33},()=>knot(.5,.5)),[...M.defaultPathPoints(),{x:.5,y:.5}],M.defaultPathPoints().map((p,i)=>i? p:{...p,in:{x:NaN,y:0}}),M.defaultPathPoints().map((p,i)=>i?p:{...p,x:1.01}),M.defaultPathPoints().map((p,i)=>i?p:{...p,out:{x:3.1,y:0}})])assert.throws(()=>M.validateMask({...base,points}),/INVALID_MASK_PATH/);
 assert.throws(()=>M.validateMask({...base,garbage:true}),/INVALID_LAYER_MASK/);
 assert.throws(()=>M.validateMask({...base,shape:'rectangle'}),/INVALID_LAYER_MASK/);
 assert.throws(()=>M.validateAnimation(base,'properties.layer_mask.points',[{offsetTick:0,value:0}],120000),/INVALID_MASK_ANIMATION_PROPERTY/);
 const clean=M.validateMask(base);clean.points[0].out.x=2;assert.equal(base.points[0].out.x,0);
 assert.equal(M.defaultPathPoints().length,4);assert.match(M.pathSvg(base,100,80),/^M 0 0 C .* Z$/);
});
test('cubic endpoints, closing curve, mask-box transforms and bounded adaptive flatness',()=>{
 const c=circle(),flat=M.flattenPath(c,200,200);assert.deepEqual(flat[0],flat.at(-1));assert(flat.length>32&&flat.length<512);
 for(const p of flat)assert(Math.abs(Math.hypot(p.x-100,p.y-100)-60)<.1,'circle approximation must match independent radius');
 assert.equal(M.alphaAt(c,100,100,200,200),1);assert.equal(M.alphaAt(c,180,100,200,200),0);assert.equal(M.alphaAt(c,100,45,200,200),1);
 const transformed={...base,cx:.25,cy:.75,width:.2,height:.4};const start=M.flattenPath(transformed,100,100)[0];assert(Math.abs(start.x-15)<1e-10&&Math.abs(start.y-55)<1e-10);
 const closed={...base,points:[knot(.2,.2),knot(.8,.2),{...knot(.8,.8),out:{x:0,y:1}}]};closed.points[0].in={x:-.2,y:.5};assert(M.flattenPath(closed,100,100).some(p=>p.x<20),'closing edge must consume last.out and first.in');
 const extreme={...base,width:2,height:2,points:Array.from({length:32},(_,i)=>({x:i%2,y:(i%3)/2,in:{x:-2,y:-2},out:{x:3,y:3}}))};assert.throws(()=>M.flattenPath(extreme,4096,4096),/MASK_PATH_LIMIT/);
});
test('even-odd bow ties and bridged holes fill correctly; canceled bridge has no feather seam',()=>{
 const bow=polygon([[.1,.1],[.9,.9],[.1,.9],[.9,.1]]);
 assert.equal(M.alphaAt(bow,50,20,100,100),1);assert.equal(M.alphaAt(bow,20,50,100,100),0);assert.equal(M.alphaAt(bow,50,80,100,100),1);
 const hole=polygon([[.1,.1],[.9,.1],[.9,.9],[.1,.9],[.1,.1],[.3,.3],[.3,.7],[.7,.7],[.7,.3],[.3,.3]]);
 assert.equal(M.alphaAt(hole,20,50,100,100),1);assert.equal(M.alphaAt(hole,50,50,100,100),0);assert.equal(M.alphaAt(hole,5,50,100,100),0);
 const feathered={...hole,feather:.03};assert.equal(M.alphaAt(feathered,20,20,100,100),1,'retraced bridge inside solid ring must not become a soft seam');assert.equal(M.alphaAt(feathered,30,50,100,100),.5);
 // The return bridge is split at a different intermediate point; parity
 // cancellation must operate on collinear intervals, not identical segments.
 const splitBridge=polygon([[.1,.1],[.9,.1],[.9,.9],[.1,.9],[.1,.1],[.3,.3],[.3,.7],[.7,.7],[.7,.3],[.3,.3],[.2,.2]]);
 assert.equal(M.alphaAt({...splitBridge,feather:.03},20,20,100,100),1);
 const a=M.rasterizeAlpha({...hole,feather:.03},100,100),b=M.rasterizeAlpha({...splitBridge,feather:.03},100,100);assert.deepEqual(a,b);
});
test('raster preserves canvas clipping, boundary coverage, inverse and feather alpha; browser bytes match Node',()=>{
 const c={...circle(),cx:.1,feather:.04};const a=M.rasterizeAlpha(c,120,80),inv=M.rasterizeAlpha({...c,invert:true},120,80);
 assert(a[40*120]>240,'off-canvas path must retain visible interior');assert(a[40*120+110]===0);
 let fractional=0;for(let i=0;i<a.length;i++){assert(Math.abs(a[i]+inv[i]-255)<=1);if(a[i]>0&&a[i]<255)fractional++;}assert(fractional>100);
 const sandbox={};vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/engine/layer-mask.js'),'utf8'),sandbox);assert.deepEqual(Array.from(sandbox.emeLayerMask.rasterizeMask(c,120,80)),Array.from(M.rasterizeMask(c,120,80)));
 const aligned=polygon([[.205,.205],[.795,.205],[.795,.795],[.205,.795]]);assert.equal(M.alphaAt(aligned,20.5,50.5,100,100),1);const alignedRaster=M.rasterizeAlpha(aligned,100,100);for(const[x,y]of[[20,50],[79,50],[50,20],[50,79],[79,79]])assert.equal(alignedRaster[y*100+x],255,`boundary${x},${y}`);
 const degenerate={...base,points:[knot(.5,.5),knot(.5,.5),knot(.5,.5)]};assert(M.rasterizeAlpha(degenerate,32,32).every(v=>v===0));assert(M.rasterizeAlpha({...degenerate,invert:true,feather:.2},32,32).every(v=>v===255));
});
test('numeric mask animation moves the path without mutating static topology',()=>{
 const animations=[{clipId:'a',property:'properties.layer_mask.cx',keyframes:[{offsetTick:0,value:.25,easing:'linear'},{offsetTick:120000,value:.75,easing:'linear'}]}];
 M.validateAnimation(base,animations[0].property,animations[0].keyframes,120000);
 const evaluated=M.evaluateMask(base,animations,'a',60000);assert.equal(evaluated.cx,.5);assert.deepEqual(evaluated.points,base.points);evaluated.points[0].x=.1;assert.equal(base.points[0].x,0);
});
test('native cubic mask sequence preserves source alpha and jumps at the exact animated frame',t=>{
 const os=require('node:os'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process'),{OperationExecutor:E}=require('../src/engine/operations'),{CanonicalNativeAdapter:Native}=require('../src/renderers/canonical-native'),{digest}=require('../src/creative/execution-record');
 const evidence=process.env.EME_PATH_EVIDENCE,dir=fs.mkdtempSync(path.join(evidence?path.resolve(evidence):os.tmpdir(),'eme-path-native-'));if(!evidence)t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const W=160,H=96,source=path.join(dir,'half-alpha.pam'),pixels=Buffer.alloc(W*H*4,255);for(let i=3;i<pixels.length;i+=4)pixels[i]=128;
 fs.writeFileSync(source,Buffer.concat([Buffer.from(`P7\nWIDTH ${W}\nHEIGHT ${H}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`),pixels]));const hash=crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex');
 let p={};const op=(type,params)=>{const r=E.execute(p,{type,params});assert(r.success,r.error);p=r.project;};
 op('create_project',{id:'native-path',width:W,height:H,fps:{numerator:30,denominator:1},durationTicks:48000,backgroundColor:'#000000'});
 op('add_asset',{id:'white',type:'image',src:source,sha256:hash});op('add_track',{id:'visual',kind:'visual',zIndex:0});op('insert_clip',{id:'layer',trackId:'visual',type:'graphic',startTick:0,durationTicks:48000,source:{assetId:'white'},transform:{opacity:.5}});
 op('set_layer_mask',{clipId:'layer',mask:{...circle(),cx:.3,width:.4,height:.6,feather:.02}});
 op('animate_property',{clipId:'layer',property:'properties.layer_mask.cx',keyframes:[{offsetTick:0,value:.3,easing:'linear'},{offsetTick:24000,value:.7,easing:'hold'},{offsetTick:48000,value:.7,easing:'linear'}]});
 const stagingDir=path.join(dir,'render');fs.mkdirSync(stagingDir);const outputPath=path.join(dir,'final.mp4');Native.render({snapshot:{project:p,assets:[{asset_id:'white',source_path:source,real_path:fs.realpathSync(source),sha256:hash}],provenance:{snapshot_sha256:digest(p)}},stagingDir,outputPath});
 const ff=spawnSync('ffmpeg',['-v','error','-i',outputPath,'-f','rawvideo','-pix_fmt','rgb24','-'],{maxBuffer:2e6});assert.equal(ff.status,0,String(ff.stderr));assert.equal(ff.stdout.length,W*H*3*12);const checks=[];
 for(let frame=0;frame<12;frame++){const pixel=x=>ff.stdout[frame*W*H*3+(48*W+x)*3],inside=pixel(frame<6?48:112),outside=pixel(frame<6?112:48);assert(inside>=60&&inside<=68,`frame${frame}: source alpha times layer opacity must remain quarter-white, got${inside}`);assert(outside<5,`frame${frame}: animated path jumped early or late, got${outside}`);checks.push({frame,inside,outside});}
 if(evidence)fs.writeFileSync(path.join(dir,'summary.json'),JSON.stringify({passed:true,outputPath,checks,sourceAlpha:128,layerOpacity:.5,exactJumpFrame:6},null,2));
});
test('rectangle to straight path conversion preserves every raster byte including pixel-center borders',()=>{
 for(const geometry of [{cx:.5,cy:.5,width:.51,height:.51},{cx:.4,cy:.6,width:.63,height:.23},{cx:.05,cy:.95,width:.51,height:.51}])for(const feather of[0,.04])for(const invert of[false,true]){
  const rectangle={shape:'rectangle',...geometry,feather,invert},converted={...rectangle,shape:'path',points:M.defaultPathPoints()},a=M.rasterizeAlpha(rectangle,100,100),b=M.rasterizeAlpha(converted,100,100);assert.deepEqual(b,a,JSON.stringify({geometry,feather,invert}));
 }
 const m={...base,width:.51,height:.51};for(const[x,y]of[[24.5,24.5],[75.5,75.5],[50.5,75.5],[24.5,50.5],[75.5,50.5]])assert.equal(M.alphaAt(m,x,y,100,100),M.rasterizeAlpha(m,100,100)[Math.floor(y)*100+Math.floor(x)]/255);
});
test('feather raster work cap rejects excessive distance work with an actionable error',()=>{
 assert.throws(()=>M.rasterizeAlpha({...circle(),feather:.5},4096,4096),/MASK_PATH_LIMIT: raster work limit exceeded; simplify the path, lower feather or reduce resolution/);
});
