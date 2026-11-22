/** Shared SDR working-color contract for Studio source proxies and native export. */
const fs=require('node:fs'),path=require('node:path'),{spawnSync,spawn}=require('node:child_process');
const {EnvironmentResolver}=require('../engine/environment');
const {digest,fail}=require('../creative/execution-record');
const {computeFileSha256BoundedSync:fileHash}=require('../prompt-core/job-orchestrator');
const VERSION='eme-sdr-srgb/2';
const OUTPUT_ARGS=['-color_range','tv','-colorspace','bt709','-color_primaries','bt709','-color_trc','iec61966-2-1'];
const FINAL_FILTER='scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p,setparams=range=tv:color_primaries=bt709:color_trc=iec61966-2-1:colorspace=bt709';
function profile(file){
 const r=spawnSync(EnvironmentResolver.resolveFfprobe()||'ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height,pix_fmt,color_range,color_space,color_transfer,color_primaries','-of','json',file],{encoding:'utf8',timeout:15000});
 if(r.status!==0)fail('ERR_COLOR_PROFILE','Cannot inspect source color profile');
 const s=JSON.parse(r.stdout).streams?.[0];if(!s)fail('ERR_COLOR_PROFILE','Video stream missing');
 if(/^(yuva|gbrap|rgba|bgra|argb|abgr|ya)/.test(s.pix_fmt||''))fail('ERR_COLOR_PROFILE_UNSUPPORTED','Alpha-bearing video needs an alpha-preserving color pipeline; use PNG graphics for transparent layers');
 const known=x=>x&&x!=='unknown'&&x!=='unspecified',assumptions=[];
 const fallback=(key,value)=>{if(known(s[key]))return s[key];assumptions.push({field:key,assumed:value});return value;};
 const rgb=/^(rgb|bgr|0rgb|0bgr|gbrp)/.test(s.pix_fmt||'');
 const matrix=fallback('color_space',rgb?'gbr':s.width>=1280||s.height>576?'bt709':'smpte170m');
 const primaries=fallback('color_primaries',matrix==='bt470bg'?'bt470bg':matrix==='smpte170m'?'smpte170m':'bt709');
 let transfer=fallback('color_transfer','bt709');if(transfer==='iec61966-2-1')transfer='srgb';
 const range=fallback('color_range',rgb||/^yuvj/.test(s.pix_fmt||'')?'pc':'tv');
 if(!(rgb?matrix==='gbr'&&range==='pc':['bt709','smpte170m','bt470bg'].includes(matrix))||!['bt709','smpte170m','bt470bg'].includes(primaries)||!['bt709','smpte170m','srgb'].includes(transfer)||!['pc','tv'].includes(range))
  fail('ERR_COLOR_PROFILE_UNSUPPORTED','Native color management currently requires SDR BT.709 or BT.601-family footage; HDR/wide-gamut sources need explicit conversion');
 return {policy:VERSION,matrix,primaries,transfer,range,assumptions};
}
function normalizedYuv(p,format='yuv444p'){
 // Opaque RGB (including lossless phone-normalization copies) retains its
 // original transfer/primaries. Make the temporary YUV matrix explicit: the
 // automatically inserted RGB conversion otherwise defaults to BT.601.
 const rgb=p.matrix==='gbr',prefix=rgb?'scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv444p,':'';
 return prefix+`colorspace=ispace=${rgb?'bt709':p.matrix}:iprimaries=${p.primaries}:itrc=${p.transfer}:irange=${rgb?'tv':p.range}:space=bt709:primaries=bt709:trc=srgb:range=tv:format=${format}`;
}
function inputFilter(p){return normalizedYuv(p)+',scale=in_color_matrix=bt709:in_range=tv:out_range=pc,format=rgba';}
const pending=new Map();
async function previewProxy({source,sha256,cacheDir,grade}){
 if(fileHash(source)!==sha256)fail('ERR_ASSET_INTEGRITY_MISMATCH','Color preview source changed');
 const compiled=grade!==undefined?require('./canonical-color-grade').compile(grade,path.join(cacheDir,'grades')):null;
 const p=profile(source),gradeKey=compiled?{grade:{hash:compiled.gradeHash,cubeSha256:compiled.sha256,policy:compiled.policy}}:{},key=digest({sha256,profile:p,...gradeKey}),file=path.join(cacheDir,key+'.mp4');fs.mkdirSync(cacheDir,{recursive:true});
 if(fs.existsSync(file))return file;
 if(pending.has(file))return pending.get(file);
 const work=(async()=>{const temp=file+'.partial.mp4';try{
  await new Promise((resolve,reject)=>{
   const child=spawn(EnvironmentResolver.resolveFfmpeg()||'ffmpeg',['-nostdin','-v','error','-y','-i',source,'-map','0:v:0','-an','-vf',compiled?inputFilter(p)+','+compiled.filter+','+FINAL_FILTER:normalizedYuv(p,'yuv420p'),'-fps_mode','passthrough','-c:v','libx264','-preset','veryfast','-crf','12','-pix_fmt','yuv420p',...OUTPUT_ARGS,'-movflags','+faststart',temp]);
   let stderr='';child.stderr.on('data',b=>{stderr=(stderr+b).slice(-4000)});const timer=setTimeout(()=>child.kill('SIGKILL'),120000);
   child.on('error',e=>{clearTimeout(timer);reject(e)});child.on('close',code=>{clearTimeout(timer);code===0?resolve():reject(new Error('ERR_COLOR_PROXY: '+stderr))});
  });
  if(fileHash(source)!==sha256)fail('ERR_ASSET_INTEGRITY_MISMATCH','Color preview source changed during conversion');
  fs.renameSync(temp,file);fs.writeFileSync(file+'.json',JSON.stringify({sourceSha256:sha256,...p,...gradeKey},null,2));return file;
 }finally{fs.rmSync(temp,{force:true});pending.delete(file);}})();pending.set(file,work);return work;
}
module.exports={VERSION,OUTPUT_ARGS,FINAL_FILTER,profile,normalizedYuv,inputFilter,previewProxy};
