const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const Color=require('../src/renderers/sdr-color');
const {OperationExecutor:E}=require('../src/engine/operations');
const {CanonicalNativeAdapter}=require('../src/renderers/canonical-native');
const {digest}=require('../src/creative/execution-record');
const W=96,H=64,DURATION=36000;
function ff(args){const r=spawnSync('ffmpeg',['-nostdin','-v','error','-y',...args],{maxBuffer:8e6});assert.equal(r.status,0,String(r.stderr));return r.stdout;}
function hash(file){return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}
function temp(t){const p=fs.mkdtempSync(path.join(os.tmpdir(),'eme-sdr-'));t.after(()=>fs.rmSync(p,{recursive:true,force:true}));return p;}
function image(dir,id,rgb,alpha=255){const bytes=Buffer.alloc(W*H*4);for(let i=0;i<bytes.length;i+=4){for(let c=0;c<3;c++)bytes[i+c]=rgb[c];bytes[i+3]=alpha;}const src=path.join(dir,id+'.pam');fs.writeFileSync(src,Buffer.concat([Buffer.from(`P7\nWIDTH ${W}\nHEIGHT ${H}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`),bytes]));return{id,type:'image',src,sha256:hash(src)};}
function asset(file,id='video'){return{id,type:'video',src:file,sha256:hash(file)};}
function makeProject(assets,clips){let p={};function op(type,params){const r=E.execute(p,{type,params});assert.equal(r.success,true,r.error);p=r.project;}op('create_project',{id:'color-contract',width:W,height:H,fps:{numerator:10,denominator:1},durationTicks:DURATION});for(const a of assets)op('add_asset',a);clips.forEach((c,i)=>{op('add_track',{id:'t'+i,kind:'visual',zIndex:i});op('insert_clip',{id:'c'+i,trackId:'t'+i,startTick:0,durationTicks:DURATION,...c});});return p;}
function render(dir,p,assets){const stagingDir=path.join(dir,'stage-'+fs.readdirSync(dir).length);fs.mkdirSync(stagingDir);const outputPath=path.join(stagingDir,'final.mp4');const result=CanonicalNativeAdapter.render({snapshot:{project:p,assets:assets.map(a=>({asset_id:a.id,source_path:a.src,real_path:fs.realpathSync(a.src),sha256:a.sha256})),provenance:{snapshot_sha256:digest(p)}},stagingDir,outputPath});return{...result,raw:ff(['-i',outputPath,'-f','rawvideo','-pix_fmt','rgb24','-'])};}
function centerFrames(raw,expected,tolerance=5){const size=W*H*3;assert.equal(raw.length,3*size);for(let frame=0;frame<3;frame++){const center=frame*size+(H/2*W+W/2)*3;for(let c=0;c<3;c++)assert(Math.abs(raw[center+c]-expected[c])<=tolerance,`frame${frame} channel${c}: ${raw[center+c]} vs ${expected[c]}`);}}
function source(dir,name,matrix='bt709',rgb=[80,120,160]){const a=image(dir,name,rgb),file=path.join(dir,name+'.mkv');ff(['-loop','1','-framerate','10','-i',a.src,'-t','0.3','-vf',`scale=out_color_matrix=bt709:out_range=tv,format=yuv444p,colorspace=ispace=bt709:iprimaries=bt709:itrc=srgb:irange=tv:space=${matrix}:primaries=${matrix}:trc=bt709:range=tv:format=yuv444p`,'-c:v','ffv1','-colorspace',matrix,'-color_primaries',matrix,'-color_trc','bt709','-color_range','tv',file]);return file;}
test('native RGB effects and multiplicative alpha preserve generated sRGB colors and explicit output profile',t=>{
 const dir=temp(t),lower=image(dir,'lower',[40,60,100]),upper=image(dir,'upper',[200,80,30],128),assets=[lower,upper];
 const p=makeProject(assets,[{type:'graphic',source:{assetId:lower.id}},{type:'graphic',source:{assetId:upper.id},transform:{opacity:.75},effects:[{type:'contrast',parameters:{factor:.7}},{type:'brightness',parameters:{factor:1.1}}]}]);
 const r=render(dir,p,assets),alpha=128/255*.75,expected=[200,80,30].map((v,i)=>Math.min(255,Math.max(0,(v-127.5)*.7+127.5)*1.1)*alpha+[40,60,100][i]*(1-alpha));centerFrames(r.raw,expected);
 const profile=Color.profile(r.outputPath);assert.equal(profile.matrix,'bt709');assert.equal(profile.primaries,'bt709');assert.equal(profile.transfer,'srgb');assert.equal(profile.range,'tv');assert.deepEqual(profile.assumptions,[]);
});
test('BT709 and SD BT601 footage recover a known sRGB swatch in both native render and normalized source proxy',async t=>{
 const dir=temp(t);for(const matrix of ['bt709','smpte170m','bt470bg']){const file=source(dir,matrix,matrix),a=asset(file,matrix),p=makeProject([a],[{type:'video',source:{assetId:a.id,trimInTick:0,trimOutTick:DURATION}}]);
  const r=render(dir,p,[a]);centerFrames(r.raw,[80,120,160],6);
  const proxy=await Color.previewProxy({source:file,sha256:a.sha256,cacheDir:path.join(dir,'cache')});centerFrames(ff(['-i',proxy,'-f','rawvideo','-pix_fmt','rgb24','-']),[80,120,160],6);assert.equal(Color.profile(proxy).transfer,'srgb');
 }
});
test('missing SDR metadata produces explicit assumptions; PQ, HLG and wide gamut are rejected',t=>{
 const dir=temp(t),file=path.join(dir,'untagged.mkv');ff(['-f','lavfi','-i',`color=gray:s=${W}x${H}:r=10:d=0.3`,'-c:v','ffv1',file]);const p=Color.profile(file);assert.equal(p.matrix,'smpte170m');assert(p.assumptions.some(a=>a.field==='color_space'));assert(p.assumptions.some(a=>a.field==='color_transfer'));assert(p.assumptions.some(a=>a.field==='color_primaries'));
 for(const [name,trc,primaries,matrix]of[['pq','smpte2084','bt709','bt709'],['hlg','arib-std-b67','bt709','bt709'],['wide','bt709','bt2020','bt2020nc']]){const target=path.join(dir,name+'.mkv');ff(['-i',file,'-c','copy','-color_trc',trc,'-color_primaries',primaries,'-colorspace',matrix,target]);assert.throws(()=>Color.profile(target),/HDR\/wide-gamut/);}
});
test('normalized preview cache shares concurrent work and changes identity with source content',async t=>{
 const dir=temp(t),one=source(dir,'one'),two=source(dir,'two','bt709',[140,100,60]),cacheDir=path.join(dir,'cache'),request={source:one,sha256:hash(one),cacheDir};
 const [first,same]=await Promise.all([Color.previewProxy(request),Color.previewProxy(request)]);assert.equal(first,same);const stat=fs.statSync(first);assert.equal(await Color.previewProxy(request),first);assert.equal(fs.statSync(first).mtimeMs,stat.mtimeMs);
 const second=await Color.previewProxy({source:two,sha256:hash(two),cacheDir});assert.notEqual(first,second);assert.equal(JSON.parse(fs.readFileSync(second+'.json')).sourceSha256,hash(two));assert.equal(JSON.parse(fs.readFileSync(second+'.json')).policy,Color.VERSION);assert(fs.readdirSync(cacheDir).every(n=>!n.includes('partial')));
 await assert.rejects(Color.previewProxy({source:two,sha256:hash(one),cacheDir}),/source changed/);
});
test('already sRGB full-range footage is not gamma-converted twice, while alpha video is rejected explicitly',async t=>{
 const dir=temp(t),png=image(dir,'srgb',[80,120,160]),file=path.join(dir,'srgb.mkv');
 ff(['-loop','1','-framerate','10','-i',png.src,'-t','0.3','-vf','scale=out_color_matrix=bt709:out_range=pc,format=yuv444p,setparams=range=pc:color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709','-c:v','ffv1','-colorspace','bt709','-color_primaries','bt709','-color_trc','iec61966-2-1','-color_range','pc',file]);
 assert.equal(Color.profile(file).transfer,'srgb');assert.equal(Color.profile(file).range,'pc');const a=asset(file),p=makeProject([a],[{type:'video',source:{assetId:a.id,trimInTick:0,trimOutTick:DURATION}}]);centerFrames(render(dir,p,[a]).raw,[80,120,160],5);
 const transparent=path.join(dir,'alpha.mkv');ff(['-loop','1','-framerate','10','-i',png.src,'-t','0.3','-vf','format=yuva444p','-c:v','ffv1','-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709',transparent]);assert.throws(()=>Color.profile(transparent),/Alpha-bearing video/);
});
test('opaque RGB editing copies preserve source transfer and primaries through proxy and export',async t=>{
 const dir=temp(t);
 for(const matrix of ['bt709','smpte170m','bt470bg']){
  const encoded=source(dir,'encoded-'+matrix,matrix),file=path.join(dir,'rgb-'+matrix+'.mkv');
  ff(['-i',encoded,'-vf',`format=bgr0,setparams=range=pc:color_primaries=${matrix}:color_trc=bt709:colorspace=gbr`,'-c:v','ffv1','-colorspace','rgb','-color_range','pc','-color_primaries',matrix,'-color_trc','bt709',file]);
  const profile=Color.profile(file);assert.equal(profile.matrix,'gbr');assert.equal(profile.range,'pc');assert.equal(profile.primaries,matrix);assert.equal(profile.transfer,'bt709');assert.deepEqual(profile.assumptions,[]);
  const a=asset(file),p=makeProject([a],[{type:'video',source:{assetId:a.id,trimInTick:0,trimOutTick:DURATION}}]);centerFrames(render(dir,p,[a]).raw,[80,120,160],7);
  const proxy=await Color.previewProxy({source:file,sha256:a.sha256,cacheDir:path.join(dir,'cache')});centerFrames(ff(['-i',proxy,'-f','rawvideo','-pix_fmt','rgb24','-']),[80,120,160],7);
 }
 const png=image(dir,'rgb-srgb',[80,120,160]),file=path.join(dir,'rgb-srgb.mkv');
 ff(['-loop','1','-framerate','10','-i',png.src,'-t','0.3','-vf','format=bgr0,setparams=range=pc:color_primaries=bt709:color_trc=iec61966-2-1:colorspace=gbr','-c:v','ffv1','-colorspace','rgb','-color_range','pc','-color_primaries','bt709','-color_trc','iec61966-2-1',file]);
 const a=asset(file),p=makeProject([a],[{type:'video',source:{assetId:a.id,trimInTick:0,trimOutTick:DURATION}}]);centerFrames(render(dir,p,[a]).raw,[80,120,160],5);
});
