#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { PortraitAnalysisService } = require('../src/portrait/service.js');
const args = process.argv.slice(2), command = args.shift();
function option(key, fallback) {
  const i = args.indexOf('--' + key);
  return i < 0 ? fallback : args[i + 1];
}
const service = new PortraitAnalysisService({ root: option('cache'), runtime: option('runtime') });
(async () => {
  if (command === 'doctor') console.log(JSON.stringify(service.status(), null, 2));
  else if (command === 'analyze') {
    const input = option('input');
    if (!input) throw Error('Use analyze --input video.mp4 [--output analysis.json]');
    const result = await service.analyze(path.resolve(input), { onProgress: p => console.error(`${p.progress}/${p.total} frames`) });
    const text = JSON.stringify(result, null, 2);
    if (option('output')) fs.writeFileSync(path.resolve(option('output')), text, { flag: 'wx' });
    else console.log(text);
  } else if (command === 'gaze-preview') {
    if (!args.includes('--enable') || !option('input') || !option('output') || option('vertical')===undefined || option('horizontal')===undefined) throw Error('Use gaze-preview --enable --input video.mp4 --output preview.mkv --vertical degrees --horizontal degrees [--report report.json]. Experimental angular redirection only.');
    const result=await require('../src/portrait/gaze').previewGaze({enabled:true,input:path.resolve(option('input')),output:path.resolve(option('output')),angles:[Number(option('vertical')),Number(option('horizontal'))],analysisService:service,subjectId:option('subject')});
    if(option('report'))fs.writeFileSync(path.resolve(option('report')),JSON.stringify(result,null,2),{flag:'wx'});
    console.log(JSON.stringify({...result,frames:undefined},null,2));
  } else if (command === 'execute') {
    if (!option('project') || !option('operation') || !option('output')) throw Error('Use execute --project before.json --operation edit.json --output result.json');
    const result = await service.execute(JSON.parse(fs.readFileSync(option('project'))), JSON.parse(fs.readFileSync(option('operation'))));
    fs.writeFileSync(path.resolve(option('output')), JSON.stringify(result, null, 2), { flag: 'wx' });
    if (!result.success) { console.error(result.error); process.exitCode = 1; }
    else console.log('Executed portrait edit; project saved.');
  } else throw Error('Commands: doctor, analyze, execute, gaze-preview. Install runtime with python3.12 scripts/setup-portrait.py');
})().catch(e => { console.error(e.message); process.exitCode = 1; });
