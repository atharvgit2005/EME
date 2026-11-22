const test=require('node:test'),assert=require('node:assert/strict');
const {OperationExecutor:E}=require('../src/engine/operations');
const {executeToolPlan,toolContext}=require('../src/creative/tool-plan');
const {directEditOperations}=require('../src/studio/direct-edits');
const {operationPlan}=require('../src/studio/plans');
const mask={shape:'ellipse',cx:.5,cy:.5,width:.6,height:.4,feather:.05,invert:false};
function fixture(){let p={};const ops=[{type:'create_project',params:{id:'layer-contract',canvas:{width:320,height:180},timebase:{fps:{numerator:30,denominator:1},durationTicks:360000}}},{type:'add_track',params:{id:'lower',kind:'visual',zIndex:0}},{type:'add_track',params:{id:'upper',kind:'visual',zIndex:1}},{type:'insert_clip',params:{id:'lower-title',type:'text',trackId:'lower',startTick:0,durationTicks:360000,typography:{text:'Lower'}}},{type:'insert_clip',params:{id:'upper-title',type:'text',trackId:'upper',startTick:0,durationTicks:360000,typography:{text:'Upper'}}}];for(const op of ops){const r=E.execute(p,op);assert(r.success,r.error);p=r.project;}return p;}
const model=(p,operations)=>executeToolPlan(p,{schema_version:'eme.tool-plan.v1',project_id:p.id,base_revision:p.revision,decision:'edit',operations,reason:null});
function manual(p,action,extra={}){return directEditOperations(p,{action,baseRevision:p.revision,clipId:'upper-title',...extra});}
function apply(p,operations){for(const op of operations){const r=E.execute(p,op);assert(r.success,r.error);p=r.project;}return p;}
test('manual and model mask edits share the same executable Studio plan and preserve other layers',()=>{
 const p=fixture(),before=structuredClone(p),op={type:'set_layer_mask',params:{clipId:'upper-title',mask}};
 const generated=model(p,[op]);assert(generated.success,generated.error);
 const direct=manual(p,'mask',{mask});assert.deepEqual(direct.operations,[op]);
 const plan=operationPlan(p,direct.operations);assert.equal(plan.operations[0].type,'set_layer_mask');
 const edited=apply(p,direct.operations);assert.deepEqual(edited,generated.project);assert.deepEqual(edited.clips[0],p.clips[0]);assert.deepEqual(p,before);
 const removed=model(edited,[{type:'remove_layer_mask',params:{clipId:'upper-title'}}]);assert(removed.success,removed.error);assert.equal(removed.project.clips[1].properties?.layer_mask,undefined);
 const context=toolContext(edited);assert.deepEqual(context.layer_context.masks,[{clipId:'upper-title',mask}]);
});
test('mask operations reject malformed payloads, protected layers and stale model plans atomically',()=>{
 for(const change of [p=>p.tracks[1].locked=true,p=>p.clips[1].metadata={protected:true},p=>p.clips[1].metadata={editable:false},p=>p.clips[0].properties={face_safe:{required:true}}]){
  const p=fixture();change(p);const before=structuredClone(p);
  assert.equal(model(p,[{type:'set_layer_mask',params:{clipId:'upper-title',mask}}]).success,false);
  assert.throws(()=>manual(p,'mask',{mask}));assert.deepEqual(p,before);
 }
 const stale=fixture();const rejected=executeToolPlan(stale,{schema_version:'eme.tool-plan.v1',project_id:stale.id,base_revision:stale.revision-1,decision:'edit',operations:[{type:'set_layer_mask',params:{clipId:'upper-title',mask}}],reason:null});assert.equal(rejected.success,false);assert.strictEqual(rejected.project,stale);
 for(const bad of [{...mask,feather:Infinity},{...mask,width:-.1},{...mask,shape:'url(file:///etc/passwd)'},{...mask,url:'external'}]){
  const p=fixture(),r=model(p,[{type:'set_layer_mask',params:{clipId:'upper-title',mask:bad}}]);assert.equal(r.success,false);assert.strictEqual(r.project,p);assert.throws(()=>manual(p,'mask',{mask:bad}));
 }
});
test('layer swaps reorder entire tracks and reject protected or locked counterparts',()=>{
 const p=fixture(),edit=manual(p,'reorder_layer',{direction:'down'}),changed=apply(p,edit.operations);
 assert.equal(changed.tracks[0].zIndex,1);assert.equal(changed.tracks[1].zIndex,0);assert.deepEqual(changed.clips,p.clips);
 const byModel=model(p,edit.operations);assert(byModel.success,byModel.error);assert.deepEqual(byModel.project,changed);
 for(const change of [p=>p.tracks[0].locked=true,p=>p.clips[0].metadata={protected:true},p=>p.clips[0].properties={subject_safe:{videoClipId:'video'}}]){
  const blocked=fixture();change(blocked);assert.throws(()=>manual(blocked,'reorder_layer',{direction:'down'}));assert.equal(model(blocked,edit.operations).success,false);
 }
 for(const orders of [[{trackId:'lower',zIndex:1}],[{trackId:'lower',zIndex:3},{trackId:'lower',zIndex:4}],[{trackId:'missing',zIndex:4}]])assert.equal(model(p,[{type:'reorder_tracks',params:{trackOrders:orders}}]).success,false);
});

test('Studio glyph preview uses native rasterizer, caches plain text, and invalidates when text changes',async t=>{
 const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
 const {StudioServer}=require('../src/studio/server');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'eme-glyph-preview-')),server=new StudioServer({root,port:0});
 t.after(async()=>{await server.close();fs.rmSync(root,{recursive:true,force:true});});
 let p=fixture();fs.writeFileSync(server.projectPath,JSON.stringify(p));await server.start();
 const first=await fetch(server.origin+'/api/clip-glyph/upper-title');assert.equal(first.status,200,await first.clone().text());const a=Buffer.from(await first.arrayBuffer());assert.equal(a.subarray(1,4).toString(),'PNG');
 const cached=await fetch(server.origin+'/api/clip-glyph/upper-title');assert.deepEqual(Buffer.from(await cached.arrayBuffer()),a);
 p=apply(p,[{type:'modify_clip',params:{clipId:'upper-title',typography:{text:'Changed'}}}]);fs.writeFileSync(server.projectPath,JSON.stringify(p));
 const changed=await fetch(server.origin+'/api/clip-glyph/upper-title');assert.equal(changed.status,200);assert.notDeepEqual(Buffer.from(await changed.arrayBuffer()),a);
 assert.equal((await fetch(server.origin+'/api/clip-glyph/missing')).status,404);
 assert.equal((await fetch(server.origin+'/api/clip-glyph/upper-title?frame=-1')).status,400);
});
