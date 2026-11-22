const test=require('node:test'),assert=require('node:assert/strict');
const {OperationExecutor:E}=require('../src/engine/operations'),{executeToolPlan,toolContext}=require('../src/creative/tool-plan'),{directEditOperations}=require('../src/studio/direct-edits'),{operationPlan}=require('../src/studio/plans'),{BACKENDS}=require('../src/renderers/native-capabilities');
const knot=(x,y,ix=x,iy=y,ox=x,oy=y)=>({x,y,in:{x:ix,y:iy},out:{x:ox,y:oy}});
const mask={shape:'path',cx:.5,cy:.5,width:.8,height:.7,feather:.015,invert:false,points:[knot(.1,.2,.1,.2,.4,-.1),knot(.9,.2,.6,-.1,1.1,.7),knot(.5,.95,.8,.8,.2,.8)]};
function fixture(){let p={};for(const[type,params]of[['create_project',{id:'fresh-path-contract',width:270,height:480,durationTicks:360000}],['add_track',{id:'bottom',kind:'visual',zIndex:0}],['add_track',{id:'top',kind:'visual',zIndex:1}],['insert_clip',{id:'retained',type:'text',trackId:'bottom',startTick:0,durationTicks:360000,typography:{text:'KEEP THIS'}}],['insert_clip',{id:'target',type:'text',trackId:'top',startTick:0,durationTicks:360000,typography:{text:'CURVED WINDOW'},transform:{x:4,y:18,rotation:-12,scaleX:1.1,scaleY:.8}}]]){const r=E.execute(p,{type,params});assert(r.success,r.error);p=r.project;}return p}
function model(p,operations){return executeToolPlan(p,{schema_version:'eme.tool-plan.v1',project_id:p.id,base_revision:p.revision,decision:'edit',reason:null,operations})}
function manual(p,m){return directEditOperations(p,{baseRevision:p.revision,clipId:'target',action:'mask',mask:m})}
test('freeform JSON follows the same executable manual, model-tool and review contract',()=>{
 const p=fixture(),before=structuredClone(p),op={type:'set_layer_mask',params:{clipId:'target',mask:structuredClone(mask)}};
 const generated=model(p,JSON.parse(JSON.stringify([op])));assert(generated.success,generated.error);assert.deepEqual(manual(p,mask).operations,[op]);assert.deepEqual(operationPlan(p,[op]).operations.map(({type,params})=>({type,params})),[op]);
 const applied=E.execute(p,op);assert(applied.success,applied.error);assert.deepEqual(applied.project,generated.project);assert.deepEqual(generated.project.clips[0],p.clips[0]);assert.deepEqual(generated.project.clips[1].transform,p.clips[1].transform);assert.deepEqual(p,before);
 const context=toolContext(generated.project);assert.match(context.layer_context.operations.set_layer_mask,/path/);assert.match(context.layer_context.operations.set_layer_mask,/even-odd/);assert.deepEqual(context.layer_context.masks[0].mask,mask);assert(BACKENDS.verifiedNative.masks.shapes.includes('path'));
});
test('box animation preserves knots, vertex animation rejects, removal clears only mask channels',()=>{
 let p=fixture(),r=model(p,[{type:'set_layer_mask',params:{clipId:'target',mask}},{type:'animate_property',params:{clipId:'target',property:'properties.layer_mask.cx',keyframes:[{offsetTick:0,value:.4,easing:'linear'},{offsetTick:360000,value:.6,easing:'easeInOut'}]}}]);assert(r.success,r.error);p=r.project;assert.deepEqual(p.clips[1].properties.layer_mask.points,mask.points);
 const bad=model(p,[{type:'animate_property',params:{clipId:'target',property:'properties.layer_mask.points.0.x',keyframes:[{offsetTick:0,value:.1,easing:'linear'},{offsetTick:360000,value:.8,easing:'linear'}]}}]);assert.equal(bad.success,false);assert.strictEqual(bad.project,p);
 r=model(p,[{type:'remove_layer_mask',params:{clipId:'target'}}]);assert(r.success,r.error);assert.equal(r.project.clips[1].properties?.layer_mask,undefined);assert.equal(r.project.animations.filter(a=>a.clipId==='target'&&a.property.startsWith('properties.layer_mask')).length,0);assert.deepEqual(r.project.clips[0],p.clips[0]);
});
test('malformed paths, stale requests and protected dependencies cannot partially apply',()=>{
 const invalid=[{...mask,points:mask.points.slice(0,2)},{...mask,points:mask.points.map((p,i)=>i?p:{...p,x:1.2})},{...mask,points:mask.points.map((p,i)=>i?p:{...p,in:{x:Infinity,y:0}})},{...mask,closed:false},{...mask,shape:'ellipse'}];
 for(const m of invalid){const p=fixture(),before=structuredClone(p);assert.equal(model(p,[{type:'set_layer_mask',params:{clipId:'target',mask:m}}]).success,false);assert.throws(()=>manual(p,m));assert.deepEqual(p,before)}
 for(const mutate of[p=>p.clips[1].metadata={protected:true},p=>p.tracks[1].locked=true,p=>p.clips[0].properties={face_safe:{required:true}}]){const p=fixture();mutate(p);assert.equal(model(p,[{type:'set_layer_mask',params:{clipId:'target',mask}}]).success,false);assert.throws(()=>manual(p,mask))}
 const p=fixture();assert.throws(()=>directEditOperations(p,{baseRevision:p.revision-1,clipId:'target',action:'mask',mask}));
});
