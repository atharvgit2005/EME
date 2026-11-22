const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {fileHash,childOutput}=require('../scene/service');
const {durableWrite}=require('../creative/approval-authority');
const {digest}=require('../creative/execution-record');
function receiptHash(r){const {receiptDigest,...payload}=r;return digest(payload);}
const pending=new Map();
const WORKER=path.join(__dirname,'normalize.py');
async function prepareOnce(file,{root,python='python3',expectedSha256}={}){
 const src=fs.realpathSync(file),hash=fileHash(src);
 if(expectedSha256&&expectedSha256!==hash)throw Error('NORMALIZE_SOURCE_CHANGED');
 const key=digest({version:2,source:hash,worker:fileHash(WORKER)}),dir=path.join(root,'normalized',key),receipt=path.join(dir,'receipt.json');
 if(fs.existsSync(receipt)){
  const r=JSON.parse(fs.readFileSync(receipt));
  if(r.receiptDigest!==receiptHash(r)||r.normalization?.original.sha256!==hash)throw Error('NORMALIZE_RECEIPT_CHANGED');
  if(fileHash(r.path)===r.sha256&&(!r.audioPath||fileHash(r.audioPath)===r.audioSha256))return {...r,cached:true};
  throw Error('NORMALIZE_CACHE_CHANGED');
 }
 const temp=dir+'-'+crypto.randomUUID();fs.mkdirSync(temp,{recursive:true});
 try{
  const r=JSON.parse(await childOutput(python,[WORKER],{input:{path:src,sha256:hash,directory:temp},timeoutMs:1800000}));
  if(r.error)throw Error(r.error);
  if(!r.normalized){fs.rmSync(temp,{recursive:true});return r;}
  if(fileHash(src)!==hash)throw Error('NORMALIZE_SOURCE_CHANGED');
  r.path=path.join(dir,path.basename(r.path));
  if(r.audioPath){r.audioSha256=fileHash(r.audioPath);r.audioPath=path.join(dir,path.basename(r.audioPath));}
  r.receiptDigest=receiptHash(r);durableWrite(path.join(temp,'receipt.json'),r);fs.renameSync(temp,dir);return {...r,cached:false};
 }catch(e){fs.rmSync(temp,{recursive:true,force:true});throw e;}
}
async function prepareMedia(file,options={}){
 const key=path.resolve(options.root)+':'+fs.realpathSync(file)+':'+(options.expectedSha256||'');
 if(pending.has(key))return pending.get(key);
 const p=prepareOnce(file,options).finally(()=>pending.delete(key));pending.set(key,p);return p;
}
module.exports={prepareMedia};
