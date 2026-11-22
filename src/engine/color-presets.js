/* Original mathematical looks, serialized as the existing canonical ColorGrade. */
const {createDefaultColorGrade}=require('./color-grade');
const PRESETS=Object.freeze([{id:'neutral',name:'Neutral'},{id:'warm_clean',name:'Warm clean'},{id:'soft_contrast',name:'Soft contrast'},{id:'cool_shadows',name:'Cool shadows'}]);
function createPreset(id,gradeId='grade_original'){
 const preset=PRESETS.find(p=>p.id===id);if(!preset)throw Object.assign(new Error('Unknown original color preset'),{code:'UNKNOWN_COLOR_PRESET'});
 const g=createDefaultColorGrade(gradeId,{name:preset.name});
 if(id==='warm_clean'){g.exposure=.08;g.whiteBalance.temperature=.18;g.whiteBalance.tint=.025;g.primary.gamma=[1.015,1.015,1.015];}
 if(id==='soft_contrast'){g.curves.master=[{x:0,y:.015},{x:.25,y:.225},{x:.75,y:.775},{x:1,y:.985}];g.exposure=.05;}
 if(id==='cool_shadows'){g.curves.blue=[{x:0,y:.035},{x:.45,y:.46},{x:1,y:.985}];g.curves.red=[{x:0,y:0},{x:.45,y:.44},{x:1,y:1}];g.whiteBalance.temperature=.05;}
 return g;
}
module.exports={PRESETS,createPreset};
