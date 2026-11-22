/** Canonical Rec709 grade graph bridged into EME's managed sRGB compositor. */
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const {validateColorGrade}=require('../engine/color-grade'),{gradePixelRgb}=require('../engine/color-operations');
const {srgbToLinear,linearToSrgb,rec709ToLinear,linearToRec709}=require('../engine/color-space');
const {digest,fail}=require('../creative/execution-record');
const POLICY='eme-canonical-sdr-grade/1',SIZE=33,cache=new Map();
function validateSupportedGrade(grade){
 if(!grade||typeof grade!=='object'||Array.isArray(grade))fail('ERR_NATIVE_COLOR_GRADE','An embedded canonical ColorGrade object is required');
 const validation=validateColorGrade(grade);if(!validation.valid)fail('ERR_NATIVE_COLOR_GRADE',validation.errors.join('; '));
 const top=['id','schemaVersion','revision','enabled','name','colorSpaces','exposure','whiteBalance','primary','curves','hsl','lut','skinProtection'];
 if(Object.keys(grade).some(k=>!top.includes(k)))fail('ERR_NATIVE_COLOR_GRADE','Unknown canonical grade field');
 if(!grade.enabled)return grade;
 const spaces=grade.colorSpaces;
 if(spaces.input!=='rec709'||spaces.working!=='rec709'||spaces.output!=='rec709'||(spaces.lutDomain!==undefined&&spaces.lutDomain!=='rec709'))fail('ERR_NATIVE_COLOR_GRADE','This native grade graph requires Rec709 input, working and output domains; source normalization and sRGB transfer bridging are automatic');
 if(grade.lut?.enabled)fail('ERR_NATIVE_COLOR_GRADE','External creative LUTs are not available in this native path; use an original mathematical preset or disable LUT');
 if(grade.skinProtection?.enabled)fail('ERR_NATIVE_COLOR_GRADE','Skin protection needs independent validation before native use');
 for(const [name,points]of Object.entries(grade.curves)){
  if(points.length>32||points[0].x!==0||points.at(-1).x!==1||points.some((p,i)=>i&&p.x<=points[i-1].x))fail('ERR_NATIVE_COLOR_GRADE',name+' curve needs 2–32 strictly ordered points covering 0–1');
  for(let i=0;i<points.length;i++){const p=points[i];if(p.leftControl&&(i===0||p.leftControl.x<points[i-1].x||p.leftControl.x>p.x))fail('ERR_NATIVE_COLOR_GRADE','Curve left handle must remain in its segment');if(p.rightControl&&(i===points.length-1||p.rightControl.x<p.x||p.rightControl.x>points[i+1].x))fail('ERR_NATIVE_COLOR_GRADE','Curve right handle must remain in its segment');}
 }
 return grade;
}
function gradeSrgb(rgb,grade){
 if(!grade?.enabled)return rgb.slice();
 const rec=rgb.map(v=>linearToRec709(srgbToLinear(v))),graded=gradePixelRgb(rec[0],rec[1],rec[2],grade);
 return graded.map(v=>linearToSrgb(rec709ToLinear(v)));
}
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function compile(grade,directory){
 validateSupportedGrade(grade);if(!grade.enabled)return null;
 const gradeHash=digest(grade),key=digest({policy:POLICY,size:SIZE,gradeHash});let built=cache.get(key);
 if(!built){const rows=[`# ${POLICY}`,`TITLE "EME original canonical grade"`,`LUT_3D_SIZE ${SIZE}`,'DOMAIN_MIN 0 0 0','DOMAIN_MAX 1 1 1'];for(let b=0;b<SIZE;b++)for(let g=0;g<SIZE;g++)for(let r=0;r<SIZE;r++)rows.push(gradeSrgb([r/(SIZE-1),g/(SIZE-1),b/(SIZE-1)],grade).map(v=>v.toFixed(8)).join(' '));const text=rows.join('\n')+'\n';built={text,sha256:sha(text)};if(cache.size>=16)cache.delete(cache.keys().next().value);cache.set(key,built);}
 fs.mkdirSync(directory,{recursive:true});const file=path.join(directory,key+'.cube');if(!fs.existsSync(file)||sha(fs.readFileSync(file))!==built.sha256){const temporary=file+'.'+process.pid+'.tmp';fs.writeFileSync(temporary,built.text);fs.renameSync(temporary,file);}
 const escaped=file.replace(/\\/g,'\\\\').replace(/:/g,'\\:').replace(/'/g,"'\\''");
 return{file,sha256:built.sha256,gradeHash,policy:POLICY,size:SIZE,filter:`lut3d=file='${escaped}':interp=tetrahedral`};
}
module.exports={POLICY,SIZE,validateSupportedGrade,gradeSrgb,compile};
