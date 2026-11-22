#!/usr/bin/env node
const fs=require('node:fs');
const {groundedToolContext,inspectRange}=require('../src/creative/tool-grounding');
const args=process.argv.slice(2),command=args.shift(),value=k=>{const i=args.indexOf(k);if(i<0||!args[i+1])throw Error('Missing '+k);return args[i+1];};
try{
 const p=JSON.parse(fs.readFileSync(value('--project'),'utf8'));let out;
 if(command==='context')out=groundedToolContext(p);
 else if(command==='inspect')out=inspectRange(p,{clipId:value('--clip'),sourceRange:JSON.parse(value('--range')),subjectId:args.includes('--subject')?value('--subject'):'auto'});
 else throw Error('Use context --project file, or inspect --project file --clip ID --range JSON [--subject ID].');
 process.stdout.write(JSON.stringify(out,null,2)+'\n');
}catch(e){process.stderr.write(JSON.stringify({error:e.message})+'\n');process.exitCode=1;}
