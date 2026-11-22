/** The renderer is synchronous; this separate owner can observe Studio death. */
const {spawn}=require('node:child_process');
const [worker,request,result,parent]=process.argv.slice(2),parentPid=Number(parent);
if(!Number.isSafeInteger(parentPid)||parentPid<1)process.exit(2);
const child=spawn(process.execPath,[worker,request,result],{stdio:['ignore','ignore','inherit']});
const timer=setInterval(()=>{try{process.kill(parentPid,0);}catch{
 if(process.platform==='win32')spawn('taskkill',['/pid',String(process.pid),'/T','/F'],{stdio:'ignore'});
 else process.kill(-process.pid,'SIGKILL');
}},1000);
child.once('error',e=>{console.error(e.message);});
child.once('close',(code)=>{clearInterval(timer);process.exitCode=code??1;});
