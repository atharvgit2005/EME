const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {OperationExecutor:E}=require('../src/engine/operations'),Transitions=require('../src/engine/transitions'),{CanonicalNativeAdapter:Native}=require('../src/renderers/canonical-native'),{digest}=require('../src/creative/execution-record'),{executeToolPlan}=require('../src/creative/tool-plan');
const W=96,H=64,hash=f=>crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
function ff(args){const r=spawnSync('ffmpeg',['-nostdin','-v','error','-y',...args],{maxBuffer:5e6});assert.equal(r.status,0,String(r.stderr));return r.stdout;}
function op(p,type,params){const r=E.execute(p,{type,params});assert.equal(r.success,true,r.error);return r.project;}
function fixture(t){const base=process.env.EME_TRANSITION_ARTIFACT_DIR||os.tmpdir();fs.mkdirSync(base,{recursive:true});const dir=fs.mkdtempSync(path.join(base,'eme-transitions-'));if(!process.env.EME_TRANSITION_ARTIFACT_DIR)t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));let p=op({},'create_project',{id:'transitions',width:W,height:H,fps:{numerator:30,denominator:1},durationTicks:360000,backgroundColor:'#000000'});
 for(const[id,z,start,first,second]of[['a',0,0,'red','yellow'],['b',1,120000,'blue','lime']]){const src=path.join(dir,id+'.mp4');ff(['-f','lavfi','-i',`color=${first}:s=${W}x${H}:r=30:d=2`,'-f','lavfi','-i',`color=${second}:s=${W}x${H}:r=30:d=2`,'-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0,format=rgb24,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=iec61966-2-1[v]','-map','[v]','-c:v','libx264','-crf','10',src]);p=op(p,'add_asset',{id,type:'video',src,sha256:hash(src),metadata:{duration:4}});p=op(p,'add_track',{id,kind:'visual',zIndex:z});p=op(p,'insert_clip',{id,trackId:id,type:'video',startTick:start,durationTicks:240000,source:{assetId:id,trimInTick:240000,trimOutTick:480000}});}
 function render(project,name){const stagingDir=path.join(dir,name);fs.mkdirSync(stagingDir);const outputPath=path.join(stagingDir,'final.mp4');Native.render({snapshot:{project,assets:project.assets.map(a=>({asset_id:a.id,source_path:a.src,real_path:fs.realpathSync(a.src),sha256:a.sha256})),provenance:{snapshot_sha256:digest(project)}},stagingDir,outputPath});const raw=ff(['-i',outputPath,'-f','rawvideo','-pix_fmt','rgb24','-']);return{outputPath,raw};}
 return{p,dir,render};}
const pixel=(raw,frame)=>[...raw.subarray((frame*W*H+H/2*W+W/2)*3,(frame*W*H+H/2*W+W/2)*3+3)];
const close=(actual,expected,limit=7)=>actual.forEach((v,c)=>assert(Math.abs(v-expected[c])<limit,`${actual} differs from ${expected}`));
test('native dissolve renders every overlap frame as correct source-weight blend without a black dip or repeated handle',t=>{
 const f=fixture(t),p=op(f.p,'set_transition',{clipId:'a',targetClipId:'b',durationTicks:120000}),r=f.render(p,'dissolve');assert.equal(r.raw.length,90*W*H*3);
 const outgoing=pixel(r.raw,15),incoming=pixel(r.raw,75);close(outgoing,[253,253,0]);close(incoming,[0,253,0]);
 for(let frame=0;frame<90;frame++){const alpha=Math.max(0,Math.min(1,(frame-30)/30));close(pixel(r.raw,frame),outgoing.map((v,c)=>v*(1-alpha)+incoming[c]*alpha));}
 assert.equal(Transitions.opacityAt(p,p.clips[1],180000),.5);
});
test('visual fades multiply animated opacity on actual frames and do not alter clip or source timing',t=>{
 const f=fixture(t);let p=op(f.p,'delete_clip',{clipId:'b'});p=op(p,'set_project_duration',{durationTicks:240000});const before=structuredClone(p.clips[0]);p=op(p,'set_clip_fades',{clipId:'a',fadeInTicks:60000,fadeOutTicks:60000});p=op(p,'animate_property',{clipId:'a',property:'transform.opacity',keyframes:[{offsetTick:0,value:.5,easing:'linear'},{offsetTick:240000,value:.5,easing:'linear'}]});const r=f.render(p,'fades');assert.equal(r.raw.length,60*W*H*3);assert.deepEqual(p.clips[0].source,before.source);assert.equal(p.clips[0].startTick,before.startTick);assert.equal(p.clips[0].durationTicks,before.durationTicks);
 for(let frame=0;frame<60;frame++){const local=frame*4000,alpha=Math.min(1,local/60000)*Math.min(1,(240000-local)/60000)*.5;close(pixel(r.raw,frame),[253*alpha,253*alpha,0]);}
 const zero=op(p,'set_clip_fades',{clipId:'a',fadeInTicks:0,fadeOutTicks:0});assert.equal(zero.clips[0].properties.opacity_fades,undefined);
});
test('transition constraints reject invented overlap, conflicting geometry, locked targets and source overrun atomically',t=>{
 const f=fixture(t),{p}=f,apply=(project,params)=>E.execute(project,{type:'set_transition',params:{clipId:'a',targetClipId:'b',durationTicks:120000,...params}});
 assert.equal(apply(p,{durationTicks:60000}).success,false);
 const locked=structuredClone(p);locked.tracks[1].locked=true;assert.equal(apply(locked,{}).success,false);
 const transformed=structuredClone(p);transformed.clips[1].transform={scaleX:.5};assert.equal(apply(transformed,{}).success,false);
 const overrun=structuredClone(p);overrun.assets[1].metadata.duration=3;assert.equal(apply(overrun,{}).success,false);
 const g=op(p,'set_transition',{clipId:'a',targetClipId:'b',durationTicks:120000});const moved=E.execute(g,{type:'move_clip',params:{clipId:'b',newStartTick:160000}});assert.equal(moved.success,false);assert.deepEqual(moved.project,g);
 assert.equal(E.execute(g,{type:'set_clip_fades',params:{clipId:'b',fadeInTicks:4000,fadeOutTicks:0}}).success,false);
 assert.equal(E.execute(p,{type:'set_clip_fades',params:{clipId:'a',fadeInTicks:160000,fadeOutTicks:120000}}).success,false);
 assert.equal(E.execute(p,{type:'set_clip_fades',params:{clipId:'a',fadeInTicks:1,fadeOutTicks:0}}).success,false);
 const forged=structuredClone(p);forged.assets[1].metadata.duration=10;forged.clips[1].source.trimInTick=960000;forged.clips[1].source.trimOutTick=1200000;const accepted=op(forged,'set_transition',{clipId:'a',targetClipId:'b',durationTicks:120000});assert.throws(()=>f.render(accepted,'source-overrun'),/TRANSITION_SOURCE_RANGE/);
});
test('model tools expose explicit dissolve and fade operations without repairing their arguments',t=>{
 const {p}=fixture(t),plan={schema_version:'eme.tool-plan.v1',project_id:p.id,base_revision:p.revision,decision:'edit',reason:null,operations:[{type:'set_transition',params:{clipId:'a',targetClipId:'b',durationTicks:120000}}]};const r=executeToolPlan(p,plan);assert.equal(r.success,true,r.error);assert.equal(r.project.clips[0].effects[0].parameters.transitionType,'cross_dissolve');
 const bad=structuredClone(plan);bad.operations[0].params.durationTicks=60000;assert.equal(executeToolPlan(p,bad).success,false);
 const removed=op(r.project,'remove_transition',{clipId:'a'});assert(!removed.clips[0].effects.length);
});
test('explicit adjacent overlap moves linked media, preserves source windows and composes existing audio envelopes',t=>{
 const f=fixture(t);let p=structuredClone(f.p);p.clips[1].startTick=240000;p.clips[1].trackId='a';p.timebase.durationTicks=480000;
 p=op(p,'add_track',{id:'dialogue',kind:'audio',zIndex:0});p=op(p,'add_track',{id:'captions',kind:'visual',zIndex:3});
 for(const id of ['a','b']){const src=path.join(f.dir,id+'.wav');ff(['-f','lavfi','-i',`sine=frequency=${id==='a'?300:500}:duration=4:sample_rate=48000`,'-c:a','pcm_s16le',src]);p=op(p,'add_asset',{id:id+'-audio',type:'audio',src,sha256:hash(src),metadata:{duration:4}});p=op(p,'insert_clip',{id:id+'_audio',type:'audio',trackId:'dialogue',startTick:id==='a'?0:240000,durationTicks:240000,source:{assetId:id+'-audio',trimInTick:240000,trimOutTick:480000},audio:{volume:id==='a'?.7:.9,volumeEnvelope:[{offsetTick:0,volume:id==='a'?.6:.8},{offsetTick:240000,volume:id==='a'?1.2:.4}]}});}
 p=op(p,'insert_clip',{id:'caption_b',type:'text',trackId:'captions',startTick:264000,durationTicks:60000,typography:{text:'Incoming words',fontSize:12,color:'#ffffff'},metadata:{captionSourceClipId:'b'}});
 const original=structuredClone(p),q=op(p,'create_overlap_transition',{clipId:'a',targetClipId:'b',durationTicks:120000,crossfadeAudio:true}),Audio=require('../src/engine/audio-envelope');
 assert.equal(q.clips.find(c=>c.id==='b').startTick,120000);assert.equal(q.clips.find(c=>c.id==='b_audio').startTick,120000);assert.equal(q.clips.find(c=>c.id==='caption_b').startTick,144000);assert.equal(q.timebase.durationTicks,360000);assert.notEqual(q.clips.find(c=>c.id==='a_audio').trackId,q.clips.find(c=>c.id==='b_audio').trackId);
 for(const c of original.clips){const next=q.clips.find(n=>n.id===c.id);assert.deepEqual(next.source,c.source);if(c.type==='audio')assert.equal(next.audio.volume,c.audio.volume);}
 for(const[id,at,factor]of[['a_audio',180000,.5],['b_audio',60000,.5]]){const before=original.clips.find(c=>c.id===id).audio.volumeEnvelope,after=q.clips.find(c=>c.id===id).audio.volumeEnvelope;assert(Math.abs(Audio.evaluate(after,at)-Audio.evaluate(before,at)*factor)<.0001);}
 const preserved=op(original,'create_overlap_transition',{clipId:'a',targetClipId:'b',durationTicks:120000,crossfadeAudio:false});for(const c of original.clips.filter(c=>c.type==='audio'))assert.deepEqual(preserved.clips.find(n=>n.id===c.id).audio,c.audio);
 const collision=op(original,'insert_clip',{id:'unrelated',type:'text',trackId:'captions',startTick:108000,durationTicks:60000,typography:{text:'Keep',fontSize:12,color:'#ffffff'}}),rejected=E.execute(collision,{type:'create_overlap_transition',params:{clipId:'a',targetClipId:'b',durationTicks:120000,crossfadeAudio:true}});assert.equal(rejected.success,false);assert.deepEqual(rejected.project,collision);
 const r=f.render(q,'created-overlap');assert.equal(r.raw.length,90*W*H*3);
});
