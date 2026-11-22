const test = require('node:test');
const assert = require('node:assert/strict');
const { directEditOperations } = require('../src/studio/direct-edits.js');
const { OperationExecutor } = require('../src/engine/operations.js');

function fixture() {
  return { id:'manual-animation', schemaVersion:'1.0.0', revision:1, title:'Motion',
    canvas:{width:640,height:360},
    timebase:{ticksPerSecond:120000,fps:{numerator:30,denominator:1},durationTicks:720000,endpointConvention:'half-open'},
    assets:[],tracks:[{id:'titles',name:'Titles',kind:'visual',zIndex:1}],
    clips:[{id:'title',type:'text',trackId:'titles',startTick:240000,durationTicks:360000,typography:{text:'Motion',fontSize:32,color:'#ffffff'},transform:{x:12,y:0,opacity:1}}],animations:[] };
}
function edit(p, action, extra={}) {
  const original = structuredClone(p);
  const {operations} = directEditOperations(p,{action,baseRevision:p.revision,clipId:'title',property:'transform.x',...extra});
  assert.deepEqual(p,original,'planning is immutable');
  for (const op of operations) { const r=OperationExecutor.execute(p,op); assert.equal(r.success,true,r.error); p=r.project; }
  return p;
}
test('manual keyframes use clip-local frame times, upsert one channel, delete and restore static values',()=>{
  let p=fixture();
  p=edit(p,'set_keyframe',{offsetTick:5000,value:-80});
  p=edit(p,'set_keyframe',{offsetTick:120000,value:80});
  p=edit(p,'set_keyframe',{offsetTick:120000,value:100});
  assert.equal(p.animations.length,1);
  assert.deepEqual(p.animations[0].keyframes,[{offsetTick:4000,value:-80,easing:'linear'},{offsetTick:120000,value:100,easing:'linear'}]);
  assert.equal(p.clips[0].startTick,240000);
  p=edit(p,'delete_keyframe',{offsetTick:4000});
  assert.equal(p.animations[0].keyframes.length,1);
  p=edit(p,'delete_keyframe',{offsetTick:120000});
  assert.deepEqual(p.animations,[]);
  assert.equal(p.clips[0].transform.x,12);
});
test('manual keyframes reject unsafe values, stale edits and unsupported renderer curves',()=>{
  const p=fixture();
  for(const extra of [{offsetTick:-1,value:0},{offsetTick:400000,value:0},{offsetTick:0,value:Infinity},{offsetTick:0,value:1.1,property:'transform.opacity'},{offsetTick:0,value:0,property:'transform.scale'},{offsetTick:0,value:1,baseRevision:0},{offsetTick:0,value:1,easingDomain:null}])
    assert.throws(()=>edit(p,'set_keyframe',extra));
  p.animations=[{clipId:'title',property:'transform.x',keyframes:[{offsetTick:0,value:0,easing:'spring'}]}];
  assert.throws(()=>edit(p,'set_keyframe',{offsetTick:120000,value:1}),/easing/);
});
test('manual animation respects track locks, protected clips, and verified placement',()=>{
  for(const modify of [p=>p.tracks[0].locked=true,p=>p.clips[0].metadata={protected:true},p=>p.clips[0].metadata={editable:false},p=>p.clips[0].properties={subject_safe:{videoClipId:'video'}},p=>p.clips[0].properties={face_safe:{required:true}}]) {
    const p=fixture(); modify(p); const before=structuredClone(p);
    assert.throws(()=>edit(p,'set_keyframe',{offsetTick:0,value:0})); assert.deepEqual(p,before);
  }
});
module.exports={fixture};
