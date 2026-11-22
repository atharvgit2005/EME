const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { OperationExecutor: E } = require('../src/engine/operations');
const { executeToolPlan, toolContext } = require('../src/creative/tool-plan');
const { HyperFramesCompiler } = require('../src/renderers/hyperframes/compiler');

function fixture() {
  let p = {};
  for (const op of [
    {type:'create_project', params:{id:'motion-test',canvas:{width:640,height:360},timebase:{fps:{numerator:30,denominator:1},durationTicks:720000}}},
    {type:'add_track',params:{id:'titles',kind:'visual'}},
    {type:'insert_clip',params:{id:'title',trackId:'titles',type:'text',startTick:240000,durationTicks:240000,typography:{text:'Independent motion test',fontSize:32}}}
  ]) {
    const r=E.execute(p,op); assert.equal(r.success,true,r.error);p=r.project;
  }
  return p;
}
function plan(p,operations) {
  return {schema_version:'eme.tool-plan.v1',project_id:p.id,base_revision:p.revision,decision:'edit',operations,reason:null};
}
function animation() {
  return {type:'animate_property',params:{clipId:'title',property:'transform.x',keyframes:[
    {offsetTick:0,value:-120,easing:'linear'},
    {offsetTick:60000,value:0,easing:'power2.out'},
    {offsetTick:240000,value:0,easing:'linear'}
  ]}};
}
function update() {
  return {type:'update_keyframe',params:{clipId:'title',property:'transform.x',offsetTick:60000,value:20,easing:'easeInOut'}};
}

test('model animation creates and revises the same canonical track as direct operations',()=>{
  const p=fixture(),ops=[animation(),update()];
  const r=executeToolPlan(p,plan(p,ops));assert.equal(r.success,true,r.error);
  let expected=p;for(const op of ops)expected=E.execute(expected,op).project;
  assert.deepEqual(r.project.animations,expected.animations);
  assert.equal(r.project.revision,p.revision+2);
  assert.equal(p.animations.length,0);
  assert.equal(r.project.clips[0].startTick,240000);
  assert.equal(r.project.animations[0].keyframes[1].offsetTick,60000);
});

test('clip-local timing reaches the compiler at project start plus offset',(t)=>{
  const p=fixture(),r=executeToolPlan(p,plan(p,[animation()]));
  assert.equal(r.success,true,r.error);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'eme-animation-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const compiled=HyperFramesCompiler.compile(r.project,dir);
  const html=fs.readFileSync(compiled.entryHtmlPath,'utf8');
  assert.match(html,/duration: 0\.5, ease: "power2\.out"/);
  assert.match(html,/\n\s+2\n\s+\);/);
});

test('core animation operations enforce protection independently of the model interface',()=>{
  for(const protect of [p=>p.clips[0].metadata={protected:true},p=>p.clips[0].metadata={editable:false},p=>p.tracks[0].locked=true]){
    for(const op of [animation(),update(),{type:'remove_animation',params:{clipId:'title',property:'transform.x'}}]){
      let p=E.execute(fixture(),animation()).project;protect(p);
      const r=E.execute(p,op);assert.equal(r.success,false);assert.strictEqual(r.project,p);
    }
  }
});

test('core rejects invalid animation values and duplicate or unordered ticks atomically',()=>{
  const mutations=[
    a=>a.params.keyframes[1].offsetTick=0,
    a=>a.params.keyframes[1].offsetTick=1.25,
    a=>a.params.keyframes.reverse(),
    a=>a.params.keyframes[1].value=NaN,
    a=>a.params.keyframes[1].value='12',
    a=>{a.params.property='transform.opacity';a.params.keyframes[0].value=0;a.params.keyframes[1].value=1.5;},
    a=>a.params.keyframes=[]
  ];
  for(const mutate of mutations){const p=fixture(),op=animation();mutate(op);const r=E.execute(p,op);assert.equal(r.success,false);assert.strictEqual(r.project,p);}
  const p=E.execute(fixture(),animation()).project,op=update();op.params.value=Infinity;
  assert.equal(E.execute(p,op).success,false);assert.equal(p.animations[0].keyframes[1].value,0);
});

test('remove_animation removes only the requested channel and retains static transforms',()=>{
  let p=fixture();p.clips[0].transform={x:30};
  p=E.execute(p,animation()).project;
  const opacity=animation();opacity.params.property='transform.opacity';opacity.params.keyframes.forEach(k=>k.value=1);
  p=E.execute(p,opacity).project;
  const remove={type:'remove_animation',params:{clipId:'title',property:'transform.x'}};
  const r=executeToolPlan(p,plan(p,[remove]));assert.equal(r.success,true,r.error);
  assert.deepEqual(r.project.animations.map(a=>a.property),['transform.opacity']);
  assert.equal(r.project.clips[0].transform.x,30);assert.equal(p.animations.length,2);
  assert.equal(E.execute(r.project,remove).errorCode,'ANIMATION_NOT_FOUND');
});

test('model animation preserves evidence-bound safe layouts until revalidation',()=>{
  for(const properties of [{subject_safe:{required:true}},{face_safe:{required:true}}]){
    const p=fixture();p.clips[0].properties=properties;
    const r=executeToolPlan(p,plan(p,[animation()]));assert.equal(r.error,'REVALIDATE_SAFE_LAYOUT_REQUIRED');assert.strictEqual(r.project,p);
    const opacity=animation();opacity.params.property='transform.opacity';opacity.params.keyframes.forEach(k=>k.value=1);
    assert.equal(executeToolPlan(p,plan(p,[opacity])).error,'REVALIDATE_SAFE_LAYOUT_REQUIRED');
  }
});

test('both model operations protect locked, protected and uneditable clips atomically',()=>{
  for(const protect of [p=>p.clips[0].metadata={protected:true},p=>p.clips[0].metadata={editable:false},p=>p.tracks[0].locked=true]){
    for(const op of [animation(),update()]){
      let p=fixture();p=E.execute(p,animation()).project;protect(p);
      const before=JSON.stringify(p),r=executeToolPlan(p,plan(p,[op]));
      assert.equal(r.success,false);assert.equal(r.error,'PROTECTED_LAYER');
      assert.strictEqual(r.project,p);assert.equal(JSON.stringify(p),before);
    }
  }
});

test('invalid generated keyframes fail without sorting, snapping or numeric coercion',()=>{
  const mutations=[
    a=>a.params.keyframes[1].offsetTick=1,
    a=>a.params.keyframes[1].offsetTick=-4000,
    a=>a.params.keyframes[1].offsetTick=244000,
    a=>a.params.keyframes[1].offsetTick=0,
    a=>a.params.keyframes.reverse(),
    a=>a.params.keyframes[1].value='20',
    a=>a.params.keyframes[1].value=Infinity,
    a=>a.params.keyframes[1].value=NaN,
    a=>a.params.keyframes[1].easing='arbitraryJavascript()',
    a=>a.params.keyframes[1].extra=true,
    a=>a.params.property='typography.text',
    a=>a.params.keyframes=[],
    a=>a.params.keyframes.length=1,
    a=>a.params.clipId='missing',
    a=>{a.params.property='transform.opacity';a.params.keyframes[1].value=2;},
    a=>{a.params.property='transform.scale';a.params.keyframes[1].value=0;}
  ];
  for(const mutate of mutations){
    const p=fixture(),op=animation();mutate(op);
    const r=executeToolPlan(p,plan(p,[animation(),op]));
    assert.equal(r.success,false,JSON.stringify(op));assert.strictEqual(r.project,p);assert.deepEqual(p.animations,[]);
  }
});

test('update cannot create a missing track or key, and stale animation plans fail',()=>{
  const p=fixture();let r=executeToolPlan(p,plan(p,[update()]));assert.equal(r.success,false);
  const op=update();op.params.offsetTick=64000;
  r=executeToolPlan(p,plan(p,[animation(),op]));assert.equal(r.success,false);assert.strictEqual(r.project,p);
  r=executeToolPlan(p,{...plan(p,[animation()]),base_revision:p.revision-1});assert.equal(r.error,'STALE_PROJECT');
});

test('model context exposes editable animation coordinates, existing tracks and backend limits',()=>{
  const p=E.execute(fixture(),animation()).project,c=toolContext(p).animation_context;
  assert.equal(c.ticks_per_second,120000);assert.equal(c.frame_duration_ticks,4000);
  assert.equal(c.clips[0].startTick,240000);assert.equal(c.clips[0].durationTicks,240000);
  assert.deepEqual(c.tracks,p.animations);
  assert.ok(c.renderer_limits.verifiedNative.easings.includes('cubic-bezier(x1,y1,x2,y2)'));
  assert.ok(c.renderer_limits.verifiedNative.easings.includes('hold'));
  assert.ok(c.properties.includes('transform.scale'));
  c.tracks[0].keyframes[0].value=999;assert.equal(p.animations[0].keyframes[0].value,-120);
});

function linearProject() {
  const p=fixture(),op=animation();
  op.params.keyframes=[
    {offsetTick:0,value:-120,easing:'linear'},
    {offsetTick:120000,value:120,easing:'linear'},
    {offsetTick:240000,value:0,easing:'linear'}
  ];
  return E.execute(p,op).project;
}

test('timeline trims interpolate boundaries and retain interior motion at its absolute time',()=>{
  const p=linearProject();
  const r=E.execute(p,{type:'trim_clip',params:{clipId:'title',newStartTick:300000,newDurationTicks:120000}});
  assert.equal(r.success,true,r.error);
  assert.deepEqual(r.project.animations[0].keyframes,[
    {offsetTick:0,value:0,easing:'linear'},
    {offsetTick:60000,value:120,easing:'linear'},
    {offsetTick:120000,value:60,easing:'linear'}
  ]);
  assert.equal(p.clips[0].startTick,240000);assert.equal(p.animations[0].keyframes[0].value,-120);
});

test('split duplicates correctly sliced channels with continuous boundary and end hold',()=>{
  const p=linearProject();
  const r=E.execute(p,{type:'split_clip',params:{clipId:'title',splitTick:300000,newClipId:'right'}});
  assert.equal(r.success,true,r.error);
  assert.deepEqual(r.project.animations.map(a=>({id:a.clipId,keys:a.keyframes.map(k=>[k.offsetTick,k.value])})),[
    {id:'title',keys:[[0,-120],[60000,0]]},
    {id:'right',keys:[[0,0],[60000,120],[180000,0]]}
  ]);
  const shortened=linearProject();shortened.animations[0].keyframes.pop();
  const held=E.execute(shortened,{type:'split_clip',params:{clipId:'title',splitTick:420000,newClipId:'hold'}});
  assert.equal(held.success,true,held.error);
  assert.deepEqual(held.project.animations.find(a=>a.clipId==='hold').keyframes.map(k=>[k.offsetTick,k.value]),[[0,120],[60000,120]]);
});

test('extending an animated clip holds its endpoint values and splits retain source trims',()=>{
  const p=linearProject();
  const r=E.execute(p,{type:'trim_clip',params:{clipId:'title',newStartTick:180000,newDurationTicks:360000}});
  assert.equal(r.success,true,r.error);
  assert.deepEqual(r.project.animations[0].keyframes.map(k=>[k.offsetTick,k.value]),[[0,-120],[60000,-120],[180000,120],[300000,0],[360000,0]]);
  p.assets.push({id:'source',type:'video',src:'/unused.mp4',sha256:'a'.repeat(64)});
  p.clips[0].type='video';delete p.clips[0].typography;
  p.clips[0].source={assetId:'source',trimInTick:600000,trimOutTick:840000};
  const split=E.execute(p,{type:'split_clip',params:{clipId:'title',splitTick:300000,newClipId:'right'}});
  assert.equal(split.success,true,split.error);
  assert.deepEqual(split.project.clips.map(c=>[c.source.trimInTick,c.source.trimOutTick,c.durationTicks]),[[600000,660000,60000],[660000,840000,180000]]);
});

test('unsupported spring animation cannot be silently changed by trim or split',()=>{
  const p=E.execute(fixture(),animation()).project;
  p.animations[0].keyframes[1].easing='spring';
  for(const op of [{type:'trim_clip',params:{clipId:'title',newDurationTicks:180000}},{type:'split_clip',params:{clipId:'title',splitTick:300000,newClipId:'right'}}]){
    const r=E.execute(p,op);assert.equal(r.errorCode,'UNSUPPORTED_ANIMATION_SLICE');assert.strictEqual(r.project,p);
  }
});

function threeAnimatedVideos() {
  const p=fixture();
  p.assets=[{id:'footage',type:'video',src:'/unused.mp4',sha256:'b'.repeat(64),durationTicks:960000}];
  p.clips=['left','middle','right'].map((id,i)=>({id,trackId:'titles',type:'video',startTick:i*240000,durationTicks:240000,source:{assetId:'footage',trimInTick:240000,trimOutTick:480000}}));
  p.animations=p.clips.map(c=>({clipId:c.id,property:'transform.x',keyframes:[{offsetTick:0,value:0,easing:'linear'},{offsetTick:240000,value:240,easing:'linear'}]}));
  return p;
}
const motionKeys=(p,id)=>p.animations.find(a=>a.clipId===id).keyframes.map(k=>[k.offsetTick,k.value]);

test('ripple out slices only the trimmed motion while downstream motion and sources travel intact',()=>{
  const p=threeAnimatedVideos();
  // Moving downstream nonlinear motion does not require reinterpreting its curve.
  p.animations[1].keyframes[1].easing='power2.out';
  const r=E.execute(p,{type:'ripple_trim',params:{clipId:'left',edge:'end',deltaTicks:-60000}});
  assert.equal(r.success,true,r.error);
  assert.deepEqual(motionKeys(r.project,'left'),[[0,0],[180000,180]]);
  assert.deepEqual(r.project.clips.map(c=>c.startTick),[0,180000,420000]);
  assert.deepEqual(r.project.animations.find(a=>a.clipId==='middle'),p.animations[1]);
  assert.deepEqual(r.project.clips[1].source,p.clips[1].source);
  assert.equal(r.project.clips[0].source.trimOutTick,420000);
  assert.equal(p.clips[1].startTick,240000);
});

test('ripple in slices the removed head and optional gap closure keeps neighbors contiguous',()=>{
  const p=threeAnimatedVideos();
  for(const rippleShiftDownstream of [false,true]){
    const r=E.execute(p,{type:'ripple_trim',params:{clipId:'left',edge:'start',deltaTicks:60000,rippleShiftDownstream}});
    assert.equal(r.success,true,r.error);
    assert.deepEqual(motionKeys(r.project,'left'),[[0,60],[180000,240]]);
    assert.deepEqual(r.project.clips.map(c=>c.startTick),rippleShiftDownstream?[0,180000,420000]:[60000,240000,480000]);
    assert.deepEqual(r.project.clips[0].source,{assetId:'footage',trimInTick:300000,trimOutTick:480000});
    assert.deepEqual(r.project.animations.find(a=>a.clipId==='right'),p.animations[2]);
  }
});

test('sliding right extends the left hold, slices right motion and preserves central nonlinear motion',()=>{
  const p=threeAnimatedVideos();p.animations[1].keyframes[1].easing='power2.out';
  const r=E.execute(p,{type:'slide_clip',params:{clipId:'middle',deltaTicks:60000}});
  assert.equal(r.success,true,r.error);
  assert.deepEqual(r.project.clips.map(c=>[c.startTick,c.durationTicks]),[[0,300000],[300000,240000],[540000,180000]]);
  assert.deepEqual(motionKeys(r.project,'left'),[[0,0],[240000,240],[300000,240]]);
  assert.deepEqual(motionKeys(r.project,'right'),[[0,60],[180000,240]]);
  assert.deepEqual(r.project.animations.find(a=>a.clipId==='middle'),p.animations[1]);
  assert.deepEqual(r.project.clips.map(c=>[c.source.trimInTick,c.source.trimOutTick]),[[240000,540000],[240000,480000],[300000,480000]]);
});

test('sliding left contracts the left motion and restores the right head with an initial hold',()=>{
  const p=threeAnimatedVideos();
  const r=E.execute(p,{type:'slide_clip',params:{clipId:'middle',deltaTicks:-60000}});
  assert.equal(r.success,true,r.error);
  assert.deepEqual(r.project.clips.map(c=>[c.startTick,c.durationTicks]),[[0,180000],[180000,240000],[420000,300000]]);
  assert.deepEqual(motionKeys(r.project,'left'),[[0,0],[180000,180]]);
  assert.deepEqual(motionKeys(r.project,'right'),[[0,0],[60000,0],[300000,240]]);
  assert.deepEqual(r.project.clips.map(c=>[c.source.trimInTick,c.source.trimOutTick]),[[240000,420000],[240000,480000],[180000,480000]]);
});

test('ripple and slide protect every changed clip, including nonanimated neighbors',()=>{
  for(const op of [{type:'ripple_trim',params:{clipId:'left',edge:'out',deltaTicks:60000}},{type:'slide_clip',params:{clipId:'middle',deltaTicks:60000}}]){
    for(const index of [0,1,2]){
      const p=threeAnimatedVideos();p.animations=[];p.clips[index].metadata={protected:true};
      const r=E.execute(p,op);assert.equal(r.errorCode,'PROTECTED_CLIP');assert.strictEqual(r.project,p);
    }
    const p=threeAnimatedVideos();p.clips[2].metadata={editable:false};
    assert.equal(E.execute(p,op).errorCode,'PROTECTED_CLIP');
    delete p.clips[2].metadata;p.tracks[0].locked=true;
    assert.equal(E.execute(p,op).errorCode,'TRACK_LOCKED');
  }
});

test('ripple/slide reject unsupported spring trimmed neighbors, exhausted source handles and non-adjacent slides atomically',()=>{
  for(const op of [{type:'ripple_trim',params:{clipId:'left',edge:'out',deltaTicks:60000}},{type:'slide_clip',params:{clipId:'middle',deltaTicks:60000}}]){
    const p=threeAnimatedVideos();p.animations[0].keyframes[1].easing='spring';
    const r=E.execute(p,op);assert.equal(r.errorCode,'UNSUPPORTED_ANIMATION_SLICE');assert.strictEqual(r.project,p);
  }
  const left=threeAnimatedVideos();left.clips[2].source={assetId:'footage',trimInTick:0,trimOutTick:240000};
  let r=E.execute(left,{type:'slide_clip',params:{clipId:'middle',deltaTicks:-60000}});
  assert.equal(r.errorCode,'SOURCE_RANGE_OUT_OF_BOUNDS');assert.strictEqual(r.project,left);
  assert.equal(left.clips[0].durationTicks,240000);
  const right=threeAnimatedVideos();right.assets[0].durationTicks=480000;
  r=E.execute(right,{type:'slide_clip',params:{clipId:'middle',deltaTicks:60000}});
  assert.equal(r.errorCode,'SOURCE_RANGE_OUT_OF_BOUNDS');assert.strictEqual(r.project,right);
  const gap=threeAnimatedVideos();gap.clips[0].durationTicks=180000;
  r=E.execute(gap,{type:'slide_clip',params:{clipId:'middle',deltaTicks:60000}});
  assert.equal(r.errorCode,'SLIDE_BOUNDARY_ERROR');assert.strictEqual(r.project,gap);
});
