const test=require('node:test'),assert=require('node:assert/strict');
const {OperationExecutor:E}=require('../src/engine/operations');
const {directEditOperations}=require('../src/studio/direct-edits');
function project(){return{id:'guards',schemaVersion:'1.0.0',revision:3,canvas:{width:320,height:180},timebase:{fps:{numerator:30,denominator:1},ticksPerSecond:120000,durationTicks:1200000,endpointConvention:'half-open'},assets:[{id:'source',type:'video',src:'source.mp4',metadata:{duration:10}},{id:'source-audio',type:'audio',src:'audio.wav',metadata:{duration:10}}],tracks:[{id:'v',name:'Visual',kind:'visual',zIndex:0},{id:'v2',name:'Visual',kind:'visual',zIndex:1},{id:'title',name:'Visual',kind:'visual',zIndex:2},{id:'a',name:'Audio',kind:'audio',zIndex:0}],clips:['a','b','c'].map((id,i)=>({id,type:'video',trackId:'v',startTick:i*120000,durationTicks:120000,source:{assetId:'source',trimInTick:120000,trimOutTick:240000}})),animations:[]};}
function unchangedFailure(p,type,params,code){const before=structuredClone(p),r=E.execute(p,{type,params});assert.equal(r.success,false,type);assert.equal(r.errorCode,code,type+': '+r.error);assert.strictEqual(r.project,p);assert.deepEqual(p,before);return r;}
test('all direct clip mutations honor both protection flags and locks in core, not just model planning',()=>{
 const ops=[['move_clip',{clipId:'b',targetTick:480000}],['trim_clip',{clipId:'b',newDurationTicks:60000,trimOutTick:180000}],['split_clip',{clipId:'b',splitTick:180000,newClipId:'right'}],['slip_clip',{clipId:'b',deltaTicks:12000}],['apply_effect',{clipId:'b',effect:{type:'invert'}}],['ripple_delete',{clipId:'b'}],['modify_clip',{clipId:'b',transform:{opacity:.5}}]];
 for(const [type,params]of ops){assert.equal(E.execute(project(),{type,params}).success,true,type+' must be a valid control edit');for(const [setup,code]of [[p=>p.clips[1].metadata={protected:true},'PROTECTED_CLIP'],[p=>p.clips[1].metadata={editable:false},'PROTECTED_CLIP'],[p=>p.tracks[0].locked=true,'TRACK_LOCKED']]){const p=project();setup(p);unchangedFailure(p,type,params,code);}}
});
test('indirect ripple and slide changes cannot move protected neighbours; track mute and history cannot bypass protection',()=>{
 const p=project();p.clips[1].metadata={protected:true};unchangedFailure(p,'ripple_delete',{clipId:'a'},'PROTECTED_CLIP');unchangedFailure(p,'set_track_state',{trackId:'v',muted:true},'PROTECTED_CLIP');
 const q=project();q.clips[2].metadata={editable:false};unchangedFailure(q,'slide_clip',{clipId:'b',deltaTicks:12000},'PROTECTED_CLIP');
 const snapshot=structuredClone(p);snapshot.clips[1].startTick=600000;unchangedFailure(p,'restore_project_history',{snapshot},'PROTECTED_CLIP');
 const assetSwap=structuredClone(p);assetSwap.assets[0].src='different.mp4';unchangedFailure(p,'restore_project_history',{snapshot:assetSwap},'PROTECTED_CLIP');
 const animationSwap=structuredClone(p);animationSwap.animations=[{clipId:'b',property:'transform.opacity',keyframes:[{offsetTick:0,value:.5,easing:'linear'}]}];unchangedFailure(p,'restore_project_history',{snapshot:animationSwap},'PROTECTED_CLIP');
});
test('track unlock is explicit; combining unlock with appearance changes cannot bypass a locked clip',()=>{
 const p=project();p.tracks[0].locked=true;unchangedFailure(p,'set_track_state',{trackId:'v',locked:false,muted:true},'TRACK_LOCKED');
 const unlocked=E.execute(p,{type:'set_track_state',params:{trackId:'v',locked:false}});assert.equal(unlocked.success,true,unlocked.error);assert.equal(E.execute(unlocked.project,{type:'move_clip',params:{clipId:'b',targetTick:480000}}).success,true);
});
test('manual linked editing checks protected source audio before producing any operations',()=>{
 const p=project();p.clips.push({id:'linked',type:'audio',trackId:'a',startTick:120000,durationTicks:120000,source:{assetId:'source-audio',trimInTick:120000,trimOutTick:240000},metadata:{editable:false}});const before=structuredClone(p);
 assert.throws(()=>directEditOperations(p,{baseRevision:p.revision,action:'move',clipId:'b',startTick:480000}),/Protected/);assert.deepEqual(p,before);
 const detached=directEditOperations(p,{baseRevision:p.revision,action:'move',clipId:'b',linked:false,startTick:480000});assert.equal(detached.operations.length,1);
});
test('core scene proof blocks timing, layer and source edits while permitting title deletion and audio edits',()=>{
 const p=project();p.clips.push({id:'safe',type:'text',trackId:'title',startTick:0,durationTicks:360000,typography:{text:'Verified'},properties:{subject_safe:{required:true}}});
 for(const [type,params]of [['move_clip',{clipId:'b',targetTick:480000}],['trim_clip',{clipId:'b',newDurationTicks:60000,trimOutTick:180000}],['modify_clip',{clipId:'safe',typography:{text:'Different'}}],['set_track_state',{trackId:'v',muted:true}],['apply_effect',{clipId:'b',effect:{type:'invert'}}]])unchangedFailure(p,type,params,'REVALIDATE_SAFE_LAYOUT_REQUIRED');
 const deleted=E.execute(p,{type:'delete_clip',params:{clipId:'safe'}});assert.equal(deleted.success,true,deleted.error);assert.equal(E.execute(deleted.project,{type:'move_clip',params:{clipId:'b',targetTick:480000}}).success,true);
 p.clips.push({id:'music',type:'audio',trackId:'a',startTick:0,durationTicks:120000,source:{assetId:'source-audio',trimInTick:0,trimOutTick:120000}});assert.equal(E.execute(p,{type:'modify_clip',params:{clipId:'music',audio:{volume:.5}}}).success,true);
});
test('creating a distinct new project is allowed and does not inherit old groups or metadata',()=>{
 const p=project();p.clips[1].metadata={protected:true};p.layerGroups=[{id:'old',name:'Old',clipIds:['a','b']}];p.metadata={privateNotes:'old project'};
 const r=E.execute(p,{type:'create_project',params:{id:'new-project',width:320,height:180,durationTicks:120000}});assert.equal(r.success,true,r.error);assert.equal(r.project.clips.length,0);assert.equal(r.project.layerGroups,undefined);assert.equal(r.project.metadata,undefined);assert.equal(p.clips.length,3);
 unchangedFailure(p,'create_project',{id:p.id,width:320,height:180,durationTicks:120000},'PROTECTED_CLIP');
});
module.exports={project};
test('retained scene proofs block track metadata changes until binding migration exists',()=>{
 const p=project();p.clips.push({id:'safe',type:'text',trackId:'title',startTick:0,durationTicks:360000,typography:{text:'Verified'},properties:{subject_safe:{required:true}}});
 const renamed=structuredClone(p);renamed.tracks[0].name='Speaker footage';unchangedFailure(p,'restore_project_history',{snapshot:renamed},'REVALIDATE_SAFE_LAYOUT_REQUIRED');
 unchangedFailure(p,'set_track_state',{trackId:'v',locked:true},'REVALIDATE_SAFE_LAYOUT_REQUIRED');
 const reordered=structuredClone(p);reordered.tracks[0].zIndex=5;unchangedFailure(p,'restore_project_history',{snapshot:reordered},'REVALIDATE_SAFE_LAYOUT_REQUIRED');
});
