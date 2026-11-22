/** Own exactly one render process group, bounded lifetime and terminal callback. */
const {spawn}=require('node:child_process');
const path=require('node:path');
class ExportJob {
 constructor({requestPath,resultPath,timeoutMs=30*60*1000,onProgress=()=>{},onFinish=()=>{},workerPath=path.join(__dirname,'render-worker.js')}){
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1)throw Error('Invalid export deadline');
  this.finished=false;this.stopReason=null;this.stderr='';
  this.done=new Promise(resolve=>{this.resolve=resolve;});
  this.child=spawn(process.execPath,[path.join(__dirname,'export-supervisor.js'),workerPath,requestPath,resultPath,String(process.pid)],{stdio:['ignore','ignore','pipe'],detached:process.platform!=='win32'});
  this.child.stderr.on('data',d=>{this.stderr=(this.stderr+d).slice(-3000);});
  this.child.once('error',e=>{this.stderr=e.message;});
  this.child.once('close',(code,signal)=>{
   if(this.finished)return;this.finished=true;clearInterval(this.progressTimer);clearTimeout(this.deadline);
   // A killed supervisor can close its stderr before an uncooperative descendant
   // exits. Complete the owned-group escalation before releasing the busy flag.
   if(this.stopReason)this.signal('SIGKILL');clearTimeout(this.escalation);
   Promise.resolve().then(()=>onFinish({code,signal,stopReason:this.stopReason,stderr:this.stderr})).catch(e=>{this.callbackError=e;}).finally(()=>this.resolve());
  });
  this.progressTimer=setInterval(()=>{try{onProgress();}catch{}},750);this.progressTimer.unref();
  this.deadline=setTimeout(()=>this.stop('TIMED_OUT'),timeoutMs);this.deadline.unref();
 }
 signal(signal){
  if(!this.child.pid)return;
  try{if(process.platform==='win32'){spawn('taskkill',['/pid',String(this.child.pid),'/T','/F'],{stdio:'ignore'});}else process.kill(-this.child.pid,signal);}catch(e){if(e.code!=='ESRCH')this.stderr=(this.stderr+'\n'+e.message).slice(-3000);}
 }
 stop(reason='CANCELLED'){
  if(this.finished||this.stopReason)return false;
  this.stopReason=reason;this.signal('SIGTERM');this.escalation=setTimeout(()=>this.signal('SIGKILL'),1500);this.escalation.unref();return true;
 }
}
module.exports={ExportJob};
