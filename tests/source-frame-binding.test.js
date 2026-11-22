const test=require('node:test'),assert=require('node:assert/strict'),{OperationExecutor:E}=require('../src/engine/operations');
function fixture(){return{id:'bound-source',schemaVersion:'1.0.0',revision:1,canvas:{width:180,height:320},timebase:{fps:{numerator:30,denominator:1},ticksPerSecond:120000,durationTicks:360000,endpointConvention:'half-open'},assets:[{id:'s',type:'video',src:'real.mp4',sha256:'a'.repeat(64),metadata:{duration:10}}],tracks:[{id:'v',name:'Video',kind:'visual',zIndex:0}],clips:[{id:'person',type:'video',trackId:'v',startTick:0,durationTicks:360000,source:{assetId:'s',trimInTick:240000,trimOutTick:600000},properties:{reframing:{crop_rect:{x:0,y:0,width:720,height:1280},source_frame_range:{start:60,end:150,fps:{num:30,den:1},source_sha256:'a'.repeat(64)}}}}],animations:[]};}
function apply(p,type,params){const r=E.execute(p,{type,params});assert.equal(r.success,true,r.error);return r.project;}
function reject(p,type,params){const before=structuredClone(p),r=E.execute(p,{type,params});assert.equal(r.success,false);assert.equal(r.errorCode,'REVALIDATE_REFRAMING_REQUIRED');assert.strictEqual(r.project,p);assert.deepEqual(p,before);}
test('split and trim preserve exact source-bound frame endpoints without changing crop or evidence hash',()=>{
 const p=fixture(),split=apply(p,'split_clip',{clipId:'person',splitTick:180000,newClipId:'right'});assert.deepEqual(split.clips.map(c=>[c.properties.reframing.source_frame_range.start,c.properties.reframing.source_frame_range.end]),[[60,105],[105,150]]);assert.deepEqual(split.clips[1].properties.reframing.crop_rect,p.clips[0].properties.reframing.crop_rect);
 const trimmed=apply(p,'trim_clip',{clipId:'person',newStartTick:120000,newDurationTicks:240000,trimInTick:360000,trimOutTick:600000});assert.deepEqual(trimmed.clips[0].properties.reframing.source_frame_range,{start:90,end:150,fps:{num:30,den:1},source_sha256:'a'.repeat(64)});
 const ripple=apply(p,'ripple_trim',{clipId:'person',edge:'start',deltaTicks:120000});assert.equal(ripple.clips[0].properties.reframing.source_frame_range.start,90);
});
test('implicit zero video/audio split advances right source instead of replaying its head',()=>{
 for(const type of ['video','audio']){const p=fixture();p.clips[0].type=type;p.clips[0].source={assetId:'s'};delete p.clips[0].properties;p.assets[0].type=type;p.tracks[0].kind=type==='audio'?'audio':'visual';const split=apply(p,'split_clip',{clipId:'person',splitTick:180000,newClipId:'right'});assert.deepEqual(split.clips.map(c=>c.source),[{assetId:'s',trimInTick:0,trimOutTick:180000},{assetId:'s',trimInTick:180000,trimOutTick:360000}]);}
});
test('stale hashes, stale frame evidence, fractional frame cuts and framing extensions reject atomically',()=>{
 const p=fixture();reject(p,'trim_clip',{clipId:'person',trimInTick:240001,trimOutTick:600001});reject(p,'slip_clip',{clipId:'person',deltaTicks:4000});
 const stale=fixture();stale.clips[0].properties.reframing.source_frame_range.start=59;reject(stale,'split_clip',{clipId:'person',splitTick:180000,newClipId:'right'});
 const hash=fixture();hash.clips[0].properties.reframing.source_frame_range.source_sha256='b'.repeat(64);reject(hash,'split_clip',{clipId:'person',splitTick:180000,newClipId:'right'});
});
test('tracked framing can shift only through already covered exact source frames',()=>{
 const p=fixture();p.clips[0].properties.reframing.crop_track={source_sha256:'a'.repeat(64),frames:Array.from({length:91},(_,i)=>({frame:60+i,x:0,y:0,width:720,height:1280}))};const slipped=apply(p,'slip_clip',{clipId:'person',deltaTicks:4000});assert.equal(slipped.clips[0].properties.reframing.source_frame_range.end,151);reject(p,'slip_clip',{clipId:'person',deltaTicks:8000});
});
test('a fresh measured reframe can replace prior source-frame evidence without a public bypass',()=>{
 const p=fixture();p.assets[0].metadata.dimensions={width:720,height:1280};p.assets[0].metadata.portraitEvidence={sourceSha256:'a'.repeat(64),coordinateSpace:'source_pixels',variableFrameRate:false,width:720,height:1280,fps:{num:30,den:1},frameCount:300,subjects:{}};
 const r=apply(p,'reframe_portrait',{clipId:'person',decision:'edit',subjectId:'auto',framing:'keep',sourceRange:{unit:'seconds',start:'6',end:'7'},zoom:1,fitProjectDuration:false});assert.equal(r.clips[0].properties.reframing.source_frame_range.start,180);assert.equal(r.clips[0].properties.reframing.source_frame_range.end,210);
 reject(p,'trim_clip',{clipId:'person',trimInTick:720000,trimOutTick:1080000,replaceReframing:true});
});
