/** Resolve declared contract evolution while retaining the historical baseline and fixture hashes. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function contractManifest(root=path.resolve(__dirname,'..')){
 const baselinePath=path.join(root,'docs/remediation/baseline.json'),bytes=fs.readFileSync(baselinePath),baseline=JSON.parse(bytes);
 const evolution=JSON.parse(fs.readFileSync(path.join(root,'docs/remediation/contract-evolution.json'),'utf8'));
 if(evolution.version!==1||evolution.baselineSha256!==crypto.createHash('sha256').update(bytes).digest('hex')||!Array.isArray(evolution.contractUpdates))throw Error('Invalid contract evolution baseline binding');
 const contracts=baseline.contracts.map(x=>({...x})),seen=new Set();
 for(const change of evolution.contractUpdates){const existing=contracts.find(c=>c.path===change.path);if(!existing||seen.has(change.path)||existing.sha256!==change.previousSha256||!/^([a-f0-9]{64})$/.test(change.sha256)||typeof change.reason!=='string'||!change.reason.trim()||typeof change.evidence!=='string'||!change.evidence.trim())throw Error('Invalid declared contract update: '+change.path);seen.add(change.path);existing.sha256=change.sha256;}
 return {...baseline,contracts,fixtures:baseline.fixtures.map(x=>({...x})),evolution};
}
module.exports={contractManifest};
