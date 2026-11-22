#!/usr/bin/env node
/** Bounded editor regression gate. Uses isolated fixtures; no model or benchmark execution. */
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),evidence=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'eme-editor-core-')));
const tests=[
 'animation-curves','manual-keyframes','tool-plan-animation','animated-transforms','native-animation-clock',
 'layer-mask','animated-layer-mask','path-layer-mask','freeform-mask-contracts','layer-groups','studio-layer-contracts','native-transitions',
 'sdr-color','native-color-grade','clip-effects','native-blur','audio-envelope-editing','clip-batch',
 'mutation-guards','source-window','source-frame-binding','source-frame-binding-native','linked-split',
 'portrait-normalization','mask-geometry','visual-fade-slicing','linked-trim','small-text-raster',
 'studio-image-import','track-management','studio-editor-reference','contract-evolution',
 'export-job','studio-runtime','package-runtime-inventory','operation-executor-structural-sharing',
].map(name=>'tests/'+name+'.test.js');
for(const file of tests)if(!fs.existsSync(path.join(root,file)))throw Error('Missing required editor regression: '+file);
const args=['--test','--test-reporter=tap','--test-concurrency=4',...tests];
const result=spawnSync(process.execPath,args,{cwd:root,encoding:'utf8',timeout:240000,maxBuffer:32*1024*1024});
const raw=(result.stdout||'')+(result.stderr||'')+(result.error?'\n'+result.error.stack:'');fs.writeFileSync(path.join(evidence,'editor-core.tap'),raw,{flag:'wx'});
const summary={node:process.version,command:[process.execPath,...args],cwd:root,evidence,exitCode:result.status,signal:result.signal,summary:raw.split('\n').filter(l=>/^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) /.test(l))};fs.writeFileSync(path.join(evidence,'summary.json'),JSON.stringify(summary,null,2),{flag:'wx'});console.log(JSON.stringify(summary));if(result.status!==0)console.log(raw);process.exitCode=result.status===0?0:1;
