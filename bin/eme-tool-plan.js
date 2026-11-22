#!/usr/bin/env node
// Local executable model interface. Model JSON is not repaired or reinterpreted.
const fs=require('node:fs'),path=require('node:path');
const {executeToolPlan,toolContext}=require('../src/creative/tool-plan');
const args=process.argv.slice(2),command=args.shift(),get=k=>args[args.indexOf(k)+1];
try{
 if(!['context','execute'].includes(command)||!args.includes('--project'))throw Error('Usage: node bin/eme-tool-plan.js context --project project.json | execute --project project.json --plan plan.json --out result.json');
 const project=JSON.parse(fs.readFileSync(path.resolve(get('--project')),'utf8'));
 if(command==='context'){process.stdout.write(JSON.stringify(toolContext(project),null,2)+'\n');}
 else{if(!args.includes('--plan')||!args.includes('--out'))throw Error('execute requires --plan and --out');const plan=JSON.parse(fs.readFileSync(path.resolve(get('--plan')),'utf8'));const result=executeToolPlan(project,plan);const out=path.resolve(get('--out'));if(out===path.resolve(get('--project')))throw Error('Output must not overwrite the input project');fs.writeFileSync(out,JSON.stringify(result,null,2),{flag:'wx'});process.stdout.write(JSON.stringify({success:result.success,executed:result.executed,error:result.error,output:out})+'\n');if(!result.success)process.exitCode=1;}
}catch(e){process.stderr.write(e.message+'\n');process.exitCode=1;}
