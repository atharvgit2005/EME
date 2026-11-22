const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HyperFramesCapabilities: C } = require('../src/renderers/hyperframes/capabilities');
const { HyperFramesCompiler: Compiler } = require('../src/renderers/hyperframes/compiler');
const T = 120000;
function fixture() {
  return {
    id:'transition-fixture',schemaVersion:'1.0.0',revision:0,
    canvas: { width: 320, height: 180 }, timebase: {ticksPerSecond:T,endpointConvention:'half-open', durationTicks: 5*T, fps: {numerator:30, denominator:1} },
    tracks: [{id:'v',name:'Outgoing',kind:'visual',zIndex:0},{id:'incoming',name:'Incoming',kind:'visual',zIndex:1}], assets: ['a','b'].map(id => ({id,type:'video',src:`${id}.mp4`,metadata:{durationTicks:5*T}})),
    clips: [{id:'a', type:'video', trackId:'v', startTick:0,durationTicks:3*T, source:{assetId:'a',trimInTick:T,trimOutTick:4*T},effects:[{type:'transition',parameters:{transitionType:'cross_dissolve',durationTicks:T,targetClipId:'b'}}]},
      {id:'b', type:'video', trackId:'incoming', startTick:2*T,durationTicks:3*T,source:{assetId:'b',trimInTick:T,trimOutTick:4*T}}], animations:[]
  };
}
test('overlap dissolve accepts bounded real video ranges without mutating project', () => {
 const p=fixture(), before=JSON.stringify(p); assert.equal(C.validate(p).supported,true); assert.equal(JSON.stringify(p),before);
});
for (const [name,change] of Object.entries({
 'duplicate clip IDs':p=>p.clips.push(structuredClone(p.clips[1])),
 'ignored parameters':p=>p.clips[0].effects[0].parameters.easing='spring',
 'project duration overrun':p=>p.timebase.durationTicks=4*T,
 'adjacent clips without overlap':p=>p.clips[1].startTick=3*T,
 'duration mismatch':p=>p.clips[0].effects[0].parameters.durationTicks=T/2,
 'negative duration':p=>p.clips[0].effects[0].parameters.durationTicks=-T,
 'fractional ticks':p=>p.clips[0].effects[0].parameters.durationTicks=1.5,
 'unknown target':p=>p.clips[0].effects[0].parameters.targetClipId='missing',
 'self target':p=>p.clips[0].effects[0].parameters.targetClipId='a',
 'unsupported transition':p=>p.clips[0].effects[0].parameters.transitionType='wipe',
 'implicit centered handles':p=>p.clips[0].effects[0].parameters.alignment='centered',
 'duplicate transitions':p=>p.clips[0].effects.push(structuredClone(p.clips[0].effects[0])),
 'unknown track':p=>p.clips[1].trackId='other',
 'same track overlap':p=>p.clips[1].trackId='v',
 'muted incoming track':p=>p.tracks[1].muted=true,
 'wrong stacking order':p=>p.tracks[1].zIndex=-1,
 'intermediate layer':p=>p.clips.push({id:'overlay',type:'text',trackId:'incoming',startTick:2*T,durationTicks:T}),
 'transparent text':p=>p.clips[1].type='text',
 'source overrun':p=>p.clips[1].source.trimOutTick=6*T,
 'unknown media duration':p=>delete p.assets[1].metadata,
 'negative source in':p=>p.clips[1].source.trimInTick=-T,
 'retimed source':p=>p.clips[1].source.trimOutTick=3*T,
 'partial opacity':p=>p.clips[1].transform={opacity:.5},
 'partial frame coverage':p=>p.clips[1].transform={scaleX:.5},
 'competing animation':p=>p.animations.push({clipId:'b',property:'transform.opacity',keyframes:[]}),
 'blend mode':p=>p.clips[1].effects=[{type:'blendMode',parameters:{mode:'screen'}}]
})) test(`dissolve rejects ${name}`,()=>{const p=fixture();change(p);assert.equal(C.validate(p).supported,false);});
test('compiler exposes source in-point and orders incoming video above outgoing',()=>{
 const p=fixture();p.clips.reverse();const root=fs.mkdtempSync(path.join(os.tmpdir(),'eme-dissolve-'));
 try {const result=Compiler.compile(p,root), html=fs.readFileSync(result.entryHtmlPath,'utf8');
 assert(html.indexOf('id="a"')<html.indexOf('id="b"'));
 assert(html.includes('data-media-start="1"'));
 assert(!html.includes('autoplay loop'));
 assert(html.includes('immediateRender: false'));
 assert(!html.includes('autoAlpha'));
 assert(!html.includes('tl.to("#a", { opacity: 0'));
 } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('canonical OperationExecutor adds dissolve without violating track invariants',()=>{
 const p=fixture(),effect=p.clips[0].effects.pop();
 const PM=require('../src/engine/project').ProjectManager;
 assert.equal(PM.validateProject(p).valid,true,JSON.stringify(PM.validateProject(p)));
 const result=require('../src/engine/operations').OperationExecutor.execute(p,{type:'apply_effect',expectedBaseRevision:0,params:{clipId:'a',effect}});
 assert.equal(result.success,true,JSON.stringify(result));
 assert.equal(result.project.revision,1);assert.equal(PM.validateProject(result.project).valid,true);
 assert.equal(C.validate(result.project).supported,true);assert.equal(p.clips[0].effects.length,0);
});
