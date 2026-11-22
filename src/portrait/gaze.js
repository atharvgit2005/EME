const fs=require('node:fs'),path=require('node:path');
const {childOutput}=require('../scene/service');
const {PortraitAnalysisService}=require('./service');
// Standalone opt-in preview. Does not alter any canonical timeline or activate
// correction during import. The caller must supply bounded angular offsets.
async function previewGaze({input,output,angles,enabled=false,subjectId,analysisService=new PortraitAnalysisService(),runtime=process.env.EME_GAZE_RUNTIME||path.resolve(__dirname,'../../.eme/gaze-runtime')}){
 if(enabled!==true)throw Error('GAZE_EXPLICIT_OPT_IN_REQUIRED');
 if(!Array.isArray(angles)||angles.length!==2||angles.some(n=>!Number.isFinite(n)||Math.abs(n)>10))throw Error('GAZE_ANGLES_REQUIRE_MINUS10_TO10');
 if(!output||fs.existsSync(output))throw Error('GAZE_NEW_OUTPUT_REQUIRED');
 const python=path.join(runtime,process.platform==='win32'?'Scripts/python.exe':'bin/python');if(!fs.existsSync(python))throw Error('GAZE_RUNTIME_NOT_CONFIGURED: python3.12 scripts/setup-gaze.py');
 const {evidence,media}=await analysisService.analyze(input);
 const r=JSON.parse(await childOutput(python,[path.join(__dirname,'gaze.py')],{input:{enabled:true,path:media.path,output:path.resolve(output),weights:path.join(runtime,'weights/warping_model/flx/12'),evidence,angles,subjectId},timeoutMs:1800000}));
 if(r.error)throw Error(r.error);return r;
}
module.exports={previewGaze};
