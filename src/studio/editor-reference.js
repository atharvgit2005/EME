// Share the tested model-facing operation descriptions with Studio's IDE agent.
// Source evidence is already in Studio.project; do not duplicate or reinterpret it here.
const {toolContext}=require('../creative/tool-plan');
const {supportedOperationTypes}=require('./plans');
const {BACKENDS}=require('../renderers/native-capabilities');
const {PRESETS,createPreset}=require('../engine/color-presets');
function editorReference(project){
 const supported=supportedOperationTypes(),allowed=new Set(supported);
 const source=toolContext({...project,assets:[],clips:[]}),contexts={};
 for(const[key,value]of Object.entries(source)){
  if(!key.endsWith('_context'))continue;
  const context=structuredClone(value);
  if(context.operations)context.operations=Object.fromEntries(Object.entries(context.operations).filter(([type])=>allowed.has(type)));
  // Actual clip and animation state is available once in the canonical project.
  delete context.clips;delete context.tracks;delete context.groups;delete context.masks;delete context.dissolves;delete context.fades;
  contexts[key]=context;
 }
 return {version:'eme.studio-editing-reference.v1',ticksPerSecond:120000,supportedOperations:supported,renderer:structuredClone(BACKENDS.verifiedNative),...contexts,
  originalColorPresets:PRESETS.map(p=>({id:p.id,name:p.name,operation:'attach_color_grade',params:{clipId:'<existing-video-clip-id>',grade:createPreset(p.id,'grade_'+p.id)}})),
  timing:'Timeline startTick is independent of source trimInTick/trimOutTick. All ranges are half-open. Video/audio source windows must cover the clip duration and stay inside measured handles; do not invent handles. Still images have no temporal source range.',
  authority:'These are operation parameters for a Studio proposal. Submit with the current requestId and baseRevision; the user reviews before applying. Tool support never establishes creative quality or renderer approval.',
  preservation:'Retain unrequested layers, source windows, caption text and animation. Locked/protected dependencies reject the whole operation. Retained scene-bound titles require replanning before composition changes.'};
}
module.exports={editorReference};
