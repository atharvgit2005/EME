const test=require('node:test');
const assert=require('node:assert/strict');
const {buildFramePlan,assessCrop,proposeStaticCrop,sparseTimingEvidence}=require('../src/creative/edit-grounding');
const {ReframingEngine}=require('../src/creative/reframing-engine');
const rate=(num,den=1)=>({num,den});
const asset=(fps=rate(30))=>({fps,frame_count:1000});
const clip=(id,start,end)=>({id,asset_id:'a',source_in_frame:start,source_out_frame:end});
test('source time remains independent of timeline position after reorder and reuse',()=>{
 const p=buildFramePlan({fps:rate(30),clips:[clip('late',300,330),clip('early',60,90),clip('replay',300,330)]},{a:asset()});
 assert.equal(p.clips[1].source_start.seconds,2);assert.equal(p.clips[1].timeline_start.seconds,1);
 assert.deepEqual([p.frames[29].source_frame,p.frames[30].source_frame,p.frames[60].source_frame],[329,60,300]);
});
test('NTSC is rational, not rounded to 24 fps',()=>{
 const p=buildFramePlan({fps:rate(24000,1001),clips:[clip('a',24,120)]},{a:asset(rate(24000,1001))});
 assert.equal(p.frame_count,96);assert.equal(p.duration.seconds,4.004);assert.equal(p.clips[0].source_start.seconds,1.001);
});
test('60 to 30 fps samples correct even frames without slowing time',()=>{
 const p=buildFramePlan({fps:rate(30),clips:[clip('a',120,240)]},{a:asset(rate(60))});
 assert.equal(p.frame_count,60);assert.equal(p.frames[59].source_frame,238);assert.equal(p.duration.seconds,2);
});
test('adjacent half-open cuts do not repeat boundary frame',()=>{
 const p=buildFramePlan({fps:rate(30),clips:[clip('a',0,30),clip('b',30,60)]},{a:asset()});
 assert.deepEqual(p.frames.map(f=>f.source_frame),Array.from({length:60},(_,i)=>i));
});
test('duplicate instance IDs, source overflow and unexplained fractional output durations are rejected',()=>{
 const run=(clips,fps=rate(30))=>buildFramePlan({fps,clips},{a:asset()});
 assert.throws(()=>run([clip('a',0,30),clip('a',30,60)]),/DUPLICATE/);
 assert.throws(()=>run([clip('a',0,1001)]),/BOUNDS/);
 assert.throws(()=>run([clip('a',0,1)],rate(24)),/NOT_EXACT/);
 assert.throws(()=>buildFramePlan({fps:rate(30),clips:[clip('a',0,30)]},{a:{...asset(),variable_frame_rate:true}}),/VFR/);
});
const obs=boxes=>boxes.map((box,frame)=>({frame,regions:[{box}]}));
test('crop covers the entire supplied movement, not only the first frame',()=>{
 const o=obs([[10,10,20,20],[80,10,20,20]]);
 assert.equal(assessCrop({crop:[0,0,50,100],width:100,height:100,observations:o}).constraints_satisfied,false);
 assert.equal(proposeStaticCrop({width:100,height:100,target:[1,2],observations:o}).status,'cannot_cover_required_regions');
});
test('two required subjects cannot fit a narrow portrait crop',()=>{
 const observations=[{frame:0,regions:[{box:[20,20,100,200]},{box:[900,20,100,200]}]}];
 const p=proposeStaticCrop({width:1280,height:720,target:[9,16],observations,minimumRegions:2});
 assert.equal(p.status,'cannot_cover_required_regions');
 assert.equal(assessCrop({crop:null,width:1280,height:720,observations,minimumRegions:2}).constraints_satisfied,true);
});
test('head at top is preserved by moving the crop up instead of using geometric center',()=>{
 const observations=obs([[350,0,220,265]]);
 const p=proposeStaticCrop({width:960,height:540,target:[9,16],observations,zoom:1.2});
 assert.equal(p.status,'feasible_static_crop');assert.equal(p.crop[1],0);assert.equal(p.assessment.constraints_satisfied,true);
});
test('unknown evidence stays unknown and sparse timestamps are not animation duration',()=>{
 assert.equal(proposeStaticCrop({width:100,height:100,target:[1,1],observations:[]}).status,'needs_observations');
 assert.equal(assessCrop({crop:null,width:100,height:100,observations:[]}).constraints_satisfied,false);
 assert.equal(sparseTimingEvidence([0,15,90]).full_animation_duration,null);
});
test('invalid regions and margins cannot produce a feasible crop',()=>{
 assert.throws(()=>proposeStaticCrop({width:100,height:100,target:[1,1],observations:obs([[-5,0,20,20]])}),/BOUNDS/);
 assert.throws(()=>proposeStaticCrop({width:100,height:100,target:[1,1],observations:[],margin:-1}),/MARGIN/);
 assert.throws(()=>assessCrop({width:100,height:100,observations:[],minimumRegions:0}),/MINIMUM/);
});
test('interval integration refuses sparse evidence and duplicate observation frames',()=>{
 const p={sourceDimensions:{width:100,height:100},targetDimensions:{width:100,height:100},sourceInterval:{startFrame:0,endFrameExclusive:3},observations:obs([[10,10,20,20]])};
 assert.equal(ReframingEngine.calculateIntervalCrop(p).status,'needs_dense_observations');
 assert.throws(()=>ReframingEngine.calculateIntervalCrop({...p,observations:[...p.observations,...p.observations]}),/OBSERVATION_FRAME/);
 assert.equal(ReframingEngine.calculateIntervalCrop({...p,observations:obs([[10,10,20,20],[12,10,20,20],[14,10,20,20]])}).status,'feasible_static_crop');
});
