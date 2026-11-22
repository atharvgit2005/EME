const fs=require('node:fs'),path=require('node:path');
const {durableWrite}=require('../creative/approval-authority');
// Only the owned native renderer's unpublished staging directories are removed.
// Requests/results and anything with a publication manifest remain available.
function cleanupStaging(dir){
 const removed=[];
 if(!fs.existsSync(dir)||fs.lstatSync(dir).isSymbolicLink())return removed;
 for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
  if(!/^canonical-[A-Za-z0-9]+$/.test(entry.name)||!entry.isDirectory()||entry.isSymbolicLink())continue;
  const target=path.join(dir,entry.name);
  if(fs.existsSync(path.join(target,'manifest.json')))continue;
  const qaPath=path.join(target,'qa.json');
  if(fs.existsSync(qaPath)&&fs.lstatSync(qaPath).isFile()&&!fs.lstatSync(qaPath).isSymbolicLink()&&fs.statSync(qaPath).size<=2*1024*1024){
    const qa=JSON.parse(fs.readFileSync(qaPath,'utf8'));
    durableWrite(path.join(dir,'diagnostics-'+entry.name+'.json'),{schema:'eme.unpublished-export-diagnostics.v1',published:false,mediaDiscarded:true,qa});
  }
  fs.rmSync(target,{recursive:true,force:true});removed.push(entry.name);
 }
 return removed;
}
function failureMessage(code,message,qa){
 if(code==='ERR_FINAL_QA_FAILED'&&qa?.checks?.some(c=>c.id==='final_loudness_peak_clipping'&&!c.passed)&&qa.audio){
  const a=qa.audio,number=v=>Number.isFinite(v)?String(v):'unavailable';
  return `Audio delivery checks failed: loudness ${number(a.integratedLufs)} LUFS, true peak ${number(a.truePeakDb)} dBFS, clipped samples ${number(a.clippedSamples)}. Required: −14 ±1 LUFS, peak ≤−1 dBFS and no clipping. Review the mix or delivery mode, then export again. Previous exports are unchanged.`;
 }

 if(code==='ENOENT'||/ENOENT:/.test(message||''))return 'A source file is unavailable. Restore the imported media, then export again. Your previous exports are unchanged.';
 if(code==='EACCES'||code==='EPERM')return 'Studio could not access a source or export folder. Check its permissions, then export again.';
 return message||'The render process stopped before completion. Export again; your previous exports are unchanged.';
}
module.exports={cleanupStaging,failureMessage};
