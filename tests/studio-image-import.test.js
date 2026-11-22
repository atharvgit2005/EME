const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
const {StudioServer}=require('../src/studio/server'),{importOperations}=require('../src/studio/plans'),{directEditOperations}=require('../src/studio/direct-edits'),{OperationExecutor:E}=require('../src/engine/operations'),{CanonicalNativeAdapter}=require('../src/renderers/canonical-native'),{digest}=require('../src/creative/execution-record');
function run(cmd,args){const r=spawnSync(cmd,args,{maxBuffer:20e6});assert.equal(r.status,0,String(r.stderr));return r.stdout;}
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'eme-image-import-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));run('python3',['-c',`from PIL import Image,ImageDraw
from pathlib import Path
p=Path(${JSON.stringify(dir)})
im=Image.new('RGBA',(200,100),(0,0,0,0));ImageDraw.Draw(im).rectangle((50,10,149,89),fill=(230,60,30,128));im.save(p/'alpha.png');im.save(p/'still.webp',lossless=True)
photo=Image.new('RGB',(80,40),(20,90,180));exif=Image.Exif();exif[274]=6;photo.save(p/'rotated.jpg',exif=exif)
im.save(p/'animated.png',save_all=True,append_images=[Image.new('RGBA',(200,100),'red')],duration=100,loop=0)
im.save(p/'bad-icc.png',icc_profile=b'not an ICC profile')`]);return dir;}
function apply(p,ops){for(const op of ops){const r=E.execute(p,op);assert(r.success,r.error);p=r.project;}return p;}
test('still import preserves alpha, orients JPEG, normalizes working color and serves actual image MIME',async t=>{
 const dir=fixture(t),server=new StudioServer({root:path.join(dir,'studio'),port:0});await server.start();t.after(()=>server.close());
 const png=await server.mediaFromFile(path.join(dir,'alpha.png'),'alpha.png'),jpeg=await server.mediaFromFile(path.join(dir,'rotated.jpg'),'rotated.jpg'),webp=await server.mediaFromFile(path.join(dir,'still.webp'),'still.webp');
 assert.equal(png.type,'image');assert.equal(png.mime,'image/png');assert.deepEqual([png.width,png.height],[200,100]);assert.deepEqual([jpeg.width,jpeg.height],[40,80]);assert.equal(jpeg.colorNormalization.exifOrientationApplied,6);assert.equal(webp.type,'image');assert.equal(png.hasAudio,false);
 const profile=JSON.parse(run('python3',['-c',`from PIL import Image
import json
im=Image.open(${JSON.stringify(png.path)})
print(json.dumps({'center':im.getpixel((100,50)),'corner':im.getpixel((0,0)),'icc':bool(im.info.get('icc_profile'))}))`]));assert.equal(profile.center[3],128);assert.equal(profile.corner[3],0);assert(profile.icc);
 for(const suffix of ['', '?poster']){const response=await fetch(server.origin+'/api/media/'+png.id+suffix);assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'image/png');assert(Buffer.from(await response.arrayBuffer()).equals(fs.readFileSync(png.path)));}
});
test('animated images and invalid embedded profiles are rejected instead of silently discarding information',async t=>{
 const dir=fixture(t),server=new StudioServer({root:path.join(dir,'studio'),port:0});
 await assert.rejects(server.mediaFromFile(path.join(dir,'animated.png'),'animated.png'),/Animated images/);await assert.rejects(server.mediaFromFile(path.join(dir,'bad-icc.png'),'bad-icc.png'),/profile|Profile/);assert.equal(server.state.media.length,0);
});
test('image timeline import preserves aspect/alpha, creates a visual layer, and permits still-duration extension',async t=>{
 const dir=fixture(t),server=new StudioServer({root:path.join(dir,'studio'),port:0}),media=await server.mediaFromFile(path.join(dir,'alpha.png'),'alpha.png');
 let p=apply({},[{type:'create_project',params:{id:'still',width:320,height:180,fps:{numerator:10,denominator:1},durationTicks:12*120000,backgroundColor:'#202c42'}}]);
 p=apply(p,importOperations(p,media,{startTick:120000,extend:true}));const clip=p.clips[0];assert.equal(clip.type,'graphic');assert.equal(p.tracks[0].kind,'visual');assert.equal(clip.startTick,120000);assert.equal(clip.durationTicks,5*120000);assert.equal(clip.transform.scaleX,1);assert(Math.abs(clip.transform.scaleY-160/180)<1e-10);assert.equal(p.assets[0].metadata.duration,undefined);
 p=apply(p,directEditOperations(p,{action:'trim_end',baseRevision:p.revision,clipId:clip.id,endTick:9*120000}).operations);assert.equal(p.clips[0].durationTicks,8*120000);
 const stagingDir=path.join(dir,'render');fs.mkdirSync(stagingDir);const outputPath=path.join(stagingDir,'out.mp4');CanonicalNativeAdapter.render({snapshot:{project:p,assets:[{asset_id:media.id,source_path:media.path,real_path:fs.realpathSync(media.path),sha256:media.sha256}],provenance:{snapshot_sha256:digest(p)}},stagingDir,outputPath});
 const raw=run('ffmpeg',['-v','error','-ss','8','-i',outputPath,'-frames:v','1','-f','rawvideo','-pix_fmt','rgb24','-']);const pixel=(x,y)=>[...raw.subarray((y*320+x)*3,(y*320+x)*3+3)];for(let c=0;c<3;c++){assert(Math.abs(pixel(160,3)[c]-[32,44,66][c])<5);const expected=[230,60,30][c]*128/255+[32,44,66][c]*(1-128/255);assert(Math.abs(pixel(160,90)[c]-expected)<5);}
});
test('fractional-fps image insertion clips its end to a complete frame inside the sequence limit',()=>{
 for(const fps of [{numerator:30000,denominator:1001},{numerator:24000,denominator:1001},{numerator:60000,denominator:1001}]){
  const p=apply({},[{type:'create_project',params:{id:'fractional-still',fps,durationTicks:14400000}}]),step=120000*fps.denominator/fps.numerator;
  for(const extend of [true,false]){const operations=importOperations(p,{id:'still',type:'image',name:'Image',width:200,height:100,path:'/unused.png'},{startTick:14350000,extend}),clip=operations.find(o=>o.type==='insert_clip').params,end=clip.startTick+clip.durationTicks;assert.equal(end,Math.round(Math.floor(14400000/step)*step));assert(end<=14400000);assert.equal(clip.startTick,Math.round(Math.round(14350000/step)*step));assert(clip.durationTicks>0);}
 }
});
