const test=require('node:test'),assert=require('node:assert/strict');
const {OperationExecutor:E}=require('../src/engine/operations');
const {operationPlan}=require('../src/studio/plans');
const {resolveSourceRange}=require('../src/creative/portrait-edit');
function fixture(){
 let p=E.execute({}, {type:'create_project',params:{id:'portrait-test',canvas:{width:270,height:480},timebase:{fps:{numerator:30,denominator:1},durationTicks:1200000}}}).project;
 const ev={sourceSha256:'a'.repeat(64),coordinateSpace:'source_pixels',variableFrameRate:false,width:1280,height:720,fps:{num:60,den:1},frameCount:601,subjects:{speaker:Array.from({length:601},(_,frame)=>({frame,left:420,right:980,headTop:100,shoulderY:370,confidence:.99}))}};
 for(const op of [
 {type:'add_asset',params:{id:'video',type:'video',src:'/unused.mp4',sha256:'a'.repeat(64),metadata:{dimensions:{width:1280,height:720},portraitEvidence:ev}}},
 {type:'add_asset',params:{id:'audio',type:'audio',src:'/unused.wav',sha256:'b'.repeat(64),metadata:{duration:11}}},
 {type:'add_track',params:{id:'v',kind:'visual'}},{type:'add_track',params:{id:'a',kind:'audio'}},
 {type:'insert_clip',params:{id:'person',trackId:'v',type:'video',startTick:0,durationTicks:1200000,source:{assetId:'video',trimInTick:0,trimOutTick:1200000}}},
 {type:'insert_clip',params:{id:'audio-person',trackId:'a',type:'audio',startTick:0,durationTicks:1200000,source:{assetId:'audio',trimInTick:0,trimOutTick:1200000}}}]) {const r=E.execute(p,op);assert.equal(r.success,true,r.error);p=r.project;}
 return p;
}
const op=(params={})=>({type:'reframe_portrait',params:{clipId:'person',decision:'edit',subjectId:'speaker',framing:'balanced_tight',sourceRange:{unit:'seconds',start:'2',end:'4'},zoom:1,fitProjectDuration:true,...params}});
test('Core executes source seconds at source fps, body centered crop, linked audio, immutable original',()=>{
 const p=fixture(),before=structuredClone(p),r=E.execute(p,op());assert.equal(r.success,true,r.error);assert.deepEqual(p,before);
 const v=r.project.clips[0],a=r.project.clips[1];assert.equal(v.source.trimInTick,240000);assert.equal(v.source.trimOutTick,480000);assert.equal(v.durationTicks,240000);assert.deepEqual(v.properties.reframing.source_frame_range,{start:120,end:240,fps:{num:60,den:1},source_sha256:'a'.repeat(64)});
 assert.deepEqual(v.properties.reframing.crop_rect,{x:498,y:0,width:405,height:720});assert.equal(a.durationTicks,v.durationTicks);assert.equal(a.source.trimInTick,v.source.trimInTick);assert.equal(r.project.timebase.durationTicks,240000);assert.equal(r.diagnostics.outputFrames,60);
});
test('Last 120 decoded frames end at 601, including frame 600; output fps never changes',()=>{
 const p=fixture();p.timebase.fps={numerator:60,denominator:1};const r=E.execute(p,op({sourceRange:{unit:'tail_frames',count:120}}));assert.equal(r.success,true,r.error);assert.equal(r.project.clips[0].properties.reframing.source_frame_range.start,481);assert.equal(r.project.clips[0].properties.reframing.source_frame_range.end,601);assert.equal(r.diagnostics.outputFrames,120);
});
test('Preserve and needs_input leave complete project and revision unchanged',()=>{
 for(const decision of ['preserve','needs_input']){const p=fixture();const r=E.execute(p,op({decision,framing:'keep',sourceRange:{unit:'keep'},fitProjectDuration:false}));assert.equal(r.success,true);assert.strictEqual(r.project,p);assert.equal(r.revision,p.revision);}
});
test('Missing body frames and wrong subject fail atomically; no center-crop fallback',()=>{
 for(const change of [p=>p.assets[0].metadata.portraitEvidence.subjects.speaker.splice(130,1),p=>delete p.assets[0].metadata.portraitEvidence.subjects.speaker]){const p=fixture();change(p);const r=E.execute(p,op());assert.equal(r.success,false);assert.strictEqual(r.project,p);}
});
test('Protected video or linked audio blocks entire edit',()=>{
 for(const index of [0,1]){const p=fixture();p.tracks[index].locked=true;const r=E.execute(p,op());assert.equal(r.success,false);assert.strictEqual(r.project,p);}
});
test('Hash binding and dimensions are enforced',()=>{
 for(const change of [e=>e.sourceSha256='b'.repeat(64),e=>e.width=1920,e=>e.variableFrameRate=true]){const p=fixture();change(p.assets[0].metadata.portraitEvidence);assert.equal(E.execute(p,op()).success,false);}
});
test('Source selections never silently round; fractional output duration is explicit failure',()=>{
 for(const sourceRange of [{unit:'seconds',start:'2.01',end:'4'},{unit:'frames',start:120,end:239},{unit:'frames',start:0,end:602},{unit:'tail_frames',count:602}])assert.equal(E.execute(fixture(),op({sourceRange})).success,false);
});
test('Model-authored crop or injected observations are rejected, never repaired',()=>{
 assert.equal(E.execute(fixture(),op({crop:[0,0,405,720]})).success,false);
 assert.equal(E.execute(fixture(),op({observations:[]})).success,false);
});
test('Unrelated layers survive; shortening whole project cannot remove them',()=>{
 let p=fixture();p.tracks.push({id:'title',name:'Title',kind:'visual',zIndex:3,muted:false,locked:false});p.clips.push({id:'keep-title',trackId:'title',type:'text',startTick:0,durationTicks:120000,typography:{text:'Keep me'}});const title=structuredClone(p.clips[2]);const r=E.execute(p,op({fitProjectDuration:false}));assert.equal(r.success,true,r.error);assert.deepEqual(r.project.clips[2],title);assert.equal(E.execute(p,op()).success,false);
});
test('Studio operation planning uses same core behavior',()=>{
 const p=fixture(),plan=operationPlan(p,[op()]);assert.equal(plan.dry_run.success,true);assert.equal(plan.operations[0].type,'reframe_portrait');assert.equal(plan.target_duration_ticks,240000);
});
test('Exact decimal and rational source arithmetic',()=>{
 const source={fps:{num:24000,den:1001},frameCount:240};const r=resolveSourceRange({unit:'frames',start:24,end:48},source,{});assert.equal(r.trimInTick,120120);assert.equal(r.trimOutTick,240240);
});
