#!/usr/bin/env node
/** Local reference-reel authoring. No changes to Studio or approval authority. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {OperationExecutor}=require('../src/engine/operations');
const {ProjectManager}=require('../src/engine/project');
const {AudioMixerEngine}=require('../src/creative/audio-mixer-engine');
const {auditFinalMedia}=require('../src/renderers/final-media-qa');
const specPath=path.resolve(process.argv[2]||''), root=path.dirname(specPath);
if(!fs.existsSync(specPath)||!process.argv[2])throw Error('Usage: node tools/recreate-reference-reel.cjs /absolute/edit-spec.json [--prepare-only|--qa-only]');
const spec=JSON.parse(fs.readFileSync(specPath)), tick=f=>f*4000;
if(spec.fps!==30)throw Error('This prototype requires 30 fps');
const hash=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const save=(name,x)=>fs.writeFileSync(path.join(root,name),JSON.stringify(x,null,2)+'\n');
const run=(bin,args)=>{let r=spawnSync(bin,args,{stdio:'inherit'});if(r.status!==0)throw Error(`${bin} exited ${r.status}`);};
let p={},operations=[];
function op(type,params){const r=OperationExecutor.execute(p,{type,params});if(!r.success)throw Error(r.error);p=r.project;operations.push({type,params});}
let last=-1,total=0;
for(const [a,b] of spec.cuts){if(!Number.isInteger(a)||!Number.isInteger(b)||a<last||b<=a)throw Error('Cuts must be ordered, disjoint, positive frame intervals');last=b;total+=b-a;}
op('create_project',{id:'reel-reference-DcbdZShTGoZ',title:spec.title,width:spec.width,height:spec.height,fps:{numerator:30,denominator:1},durationTicks:tick(total)});
op('add_asset',{id:'footage',type:'video',src:spec.source,sha256:hash(spec.source),metadata:{dimensions:{width:3840,height:2160},color:{transfer:'arib-std-b67',primaries:'bt2020'}}});
for(const [id,kind,zIndex] of [['footage','visual',0],['type','visual',1],['dialogue','audio',0],['sound-design','audio',1]])op('add_track',{id,kind,zIndex});
let cursor=0;
for(const [index,[a,b]] of spec.cuts.entries()){
 const timing={startTick:tick(cursor),durationTicks:tick(b-a),source:{assetId:'footage',trimInTick:tick(a),trimOutTick:tick(b)}};
 op('insert_clip',{id:`shot-${index+1}`,type:'video',trackId:'footage',...timing,audio:{volume:0},properties:{reframing:{enabled:true,crop_rect:spec.crop}},metadata:{sourceFrames:[a,b]}});
 op('insert_clip',{id:`voice-${index+1}`,type:'audio',trackId:'dialogue',...timing,audio:{volume:1,volumeEnvelope:[{offsetTick:0,volume:0},{offsetTick:1200,volume:1},{offsetTick:tick(b-a)-1200,volume:1},{offsetTick:tick(b-a),volume:0}]}});
 cursor+=b-a;
}
function mapSource(s){let n=0;for(const[a,b]of spec.cuts){if(s>=a/30&&s<=b/30+0.001)return n/30+s-a/30;n+=b-a;}throw Error(`Caption outside retained footage: ${s}`);}
for(const [i,c]of spec.captions.entries()){
 const start=Math.round(mapSource(c.in)*30),end=Math.min(total,Math.round(mapSource(c.out)*30));
 op('insert_clip',{id:`caption-${i+1}`,trackId:'type',type:'text',startTick:tick(start),durationTicks:tick(end-start),typography:{text:c.lines.map(l=>l[0]).join('\n'),fontSize:100,color:'#fff8ee',textAlign:'center'},metadata:{reel:{...c,sourceStart:c.in,sourceEnd:c.out}}});
}
ProjectManager.validate(p);save('project.eme.json',p);save('operations.json',operations);
save('edit-decisions.json',{duration:total/30,frames:total,source:spec.source,source_sha256:hash(spec.source),reference:spec.reference,cuts:spec.cuts.map(([a,b])=>({in:a/30,out:b/30})),removed:spec.removed,renderer:spec.renderer_note,brand:spec.brand_note});
if(process.argv.includes('--prepare-only')){console.log(`Validated EME project: ${total} frames, ${total/30}s`);process.exit();}
if(!process.argv.includes('--qa-only')){
 const python=process.env.EME_REEL_PYTHON||path.join(root,'.venv/bin/python');
 run(python,[path.join(__dirname,'reel/render.py'),specPath,'--prepare']);
 // Explicit processed source: same duration and sample clock. EME owns cuts, envelopes, mix and mastering.
 const audioProject=structuredClone(p),dialogue=path.join(root,'assets/dialogue-clean.wav'),sfx=path.join(root,'assets/sound-design.wav');
 for(const c of audioProject.clips.filter(c=>c.type==='audio')){
  c.source.assetId='clean-dialogue';
  const envelope=AudioMixerEngine.compilePeakControlEnvelope({sourcePath:dialogue,startTick:c.source.trimInTick,durationTicks:c.durationTicks,profile:{ceilingDb:-13.5,windowTicks:1200,lookaheadTicks:2400,releaseTicks:12000}});
  envelope[0].volume=0;envelope[envelope.length-1].volume=0;c.audio.volumeEnvelope=envelope;
 }
 audioProject.assets.push({id:'clean-dialogue',type:'audio',src:dialogue,sha256:hash(dialogue)},{id:'generated-sfx',type:'audio',src:sfx,sha256:hash(sfx)});
 audioProject.clips.push({id:'sfx',trackId:'sound-design',type:'audio',startTick:0,durationTicks:tick(total),source:{assetId:'generated-sfx',trimInTick:0,trimOutTick:tick(total)},audio:{volume:1}});
 ProjectManager.validate(audioProject);save('render-project.eme.json',audioProject);
 const master=path.join(root,'assets/master.wav');if(fs.existsSync(master))fs.unlinkSync(master);
 const audio=AudioMixerEngine.renderCanonicalTracks({clips:audioProject.clips,assets:new Map(audioProject.assets.map(a=>[a.id,a.src])),durationTicks:tick(total),outputPath:master});save('audio-qa.json',audio);
 run(python,[path.join(__dirname,'reel/render.py'),specPath]);
}
const qa=auditFinalMedia(p,path.join(root,'recreated-reel.mp4'));save('qa.json',qa);console.log(JSON.stringify({output:path.join(root,'recreated-reel.mp4'),status:qa.status,checks:qa.checks},null,2));if(!qa.passed)process.exitCode=1;
