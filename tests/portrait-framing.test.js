const test=require('node:test');const assert=require('node:assert/strict');
const {planPortrait}=require('../src/creative/portrait-framing');
const {ReframingEngine}=require('../src/creative/reframing-engine');
const observations=(l,r,n=10)=>Array.from({length:n},(_,frame)=>({frame,left:l,right:r,headTop:15,confidence:.95}));
const args={width:960,height:540,target:[270,480],interval:[0,10]};
test('tilted face does not bias crop away from shoulder midpoint',()=>{
 const p=ReframingEngine.calculateSubjectCrop({sourceDimensions:{width:1920,height:1080},observation:{face:{x:1120,y:100,width:100,height:130},shoulders:{left:{x:800,y:400},right:{x:1100,y:400}}},options:{shoulderMarginPx:10}});
 assert.ok(Math.abs(p.cropRect.x+p.cropRect.width/2-950)<=.5);
});
test('impossible narrow crop does not favor the last-adjusted shoulder or claim both visible',()=>{
 const p=ReframingEngine.calculateSubjectCrop({sourceDimensions:{width:960,height:540},observation:{face:{x:420,y:30,width:100,height:100},shoulders:{left:{x:220,y:220},right:{x:680,y:220}}},options:{shoulderMarginPx:20}});
 assert.equal(p.status,'CONSTRAINED_FIT');assert.ok(Math.abs(p.cropRect.x+p.cropRect.width/2-450)<=.5);
 assert.equal(p.anchorComposition.left_shoulder_visible,false);assert.equal(p.anchorComposition.right_shoulder_visible,false);
});
test('wide shoulders produce a larger centered foreground, not a small full-frame letterbox',()=>{
 const p=planPortrait({...args,observations:observations(240,680),preserveShoulders:true});
 assert.equal(p.status,'body_balanced');assert.equal(p.fit,'contain_blur');assert.ok(p.crop[2]<960&&p.crop[2]>440);
 assert.ok(p.metrics.maxShoulderImbalanceRatio<.01);assert.equal(p.metrics.bothShouldersVisible,true);
});
test('default tight portrait clips wide shoulders equally instead of adding padding',()=>{
 const p=planPortrait({...args,observations:observations(240,680)});
 assert.equal(p.fit,'crop');assert.equal(p.status,'body_balanced');assert.equal(p.metrics.bothShouldersVisible,false);
 assert.ok(Math.abs(p.metrics.minLeftClearance-p.metrics.minRightClearance)<=1);
});
test('narrow subject fits a full portrait crop with both edges visible',()=>{
 const p=planPortrait({...args,observations:observations(350,550)});
 assert.equal(p.fit,'crop');assert.equal(p.status,'body_balanced');assert.equal(p.metrics.bothShouldersVisible,true);
});
test('full interval required; missing shoulder evidence cannot be mirrored into a fact',()=>{
 assert.equal(planPortrait({...args,observations:observations(350,550,9)}).status,'needs_body_observations');
 const o=observations(350,550);delete o[4].right;assert.equal(planPortrait({...args,observations:o}).status,'needs_body_observations');
});
test('source-edge constraint reports imbalance instead of silently certifying a centered shot',()=>{
 const p=planPortrait({...args,observations:observations(0,180),preserveShoulders:false});
 assert.equal(p.status,'needs_motion_reframe');assert.ok(p.metrics.maxShoulderImbalanceRatio>.15);
});
test('moving torso cannot be certified by only fitting the first frame',()=>{
 const o=observations(350,550);o[9]={...o[9],left:550,right:750};
 assert.equal(planPortrait({...args,observations:o}).status,'needs_motion_reframe');
});
test('person box percentages are not passed off as measured shoulder edges',()=>{
 const sidecar={frames:[{tick:0,frameIndex:0,observations:[{type:'person',bounds:{x:200,y:20,width:500,height:500},confidence:.95},{type:'face',bounds:{x:500,y:30,width:80,height:100},confidence:.95}]}]};
 const o=ReframingEngine.extractObservationsFromSidecar(sidecar)[0].observation;
 assert.equal(o.shoulders,undefined);assert.ok(o.shoulderEstimate.left.confidence<.4);
 const r=ReframingEngine.calculateSubjectCrop({sourceDimensions:{width:960,height:540},observation:o});
 assert.ok(Math.abs(r.cropRect.x+r.cropRect.width/2-450)<1);
 assert.equal(r.anchorComposition.left_shoulder_visible,false);assert.equal(r.status,'CONSTRAINED_FIT');
});
