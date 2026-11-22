// Smooth measured motion, while projecting each frame back into the allowed
// shoulder-balance/headroom region. No extrapolation through detection gaps.
function planTracking({width,height,target,observations,interval,zoom=1,eyeLine=false,fps=30}){
 const [start,end]=interval;
 if(observations.length!==end-start||observations.some((o,i)=>o.frame!==start+i||![o.left,o.right,o.headTop,o.shoulderY,o.confidence].every(Number.isFinite)||o.confidence<.65||o.right<=o.left||o.left<0||o.right>width||o.headTop<0||o.shoulderY<=o.headTop||o.shoulderY>=height))throw Error('PORTRAIT_TRACKING_REQUIRES_DENSE_BODY');
 if(eyeLine&&observations.some(o=>!Array.isArray(o.face?.eyeCenter)||o.face.eyeCenter.length!==2||!o.face.eyeCenter.every(Number.isFinite)))throw Error('PORTRAIT_EYE_TRACKING_REQUIRES_DENSE_FACE');
 const gcd=(a,b)=>b?gcd(b,a%b):a,g=gcd(...target),rw=target[0]/g,rh=target[1]/g,k=Math.floor(Math.min(width/rw,height/rh)/zoom),cw=k*rw,ch=k*rh;
 if(k<1)throw Error('PORTRAIT_TRACKING_CROP_TOO_SMALL');
 const radius=Math.max(1,Math.round(fps*.12)),margin=.025*ch;
 const desired=observations.map(o=>({x:(o.left+o.right)/2-cw/2,y:eyeLine?o.face.eyeCenter[1]-.35*ch:o.headTop-.04*ch}));
 const rows=observations.map((o,i)=>{
  let sx=0,sy=0,weight=0;
  for(let j=Math.max(0,i-radius);j<=Math.min(observations.length-1,i+radius);j++){const a=radius+1-Math.abs(i-j);sx+=desired[j].x*a;sy+=desired[j].y*a;weight+=a;}
  const span=o.right-o.left,center=(o.right+o.left)/2;
  const minX=Math.max(0,center-cw/2-.07*span),maxX=Math.min(width-cw,center-cw/2+.07*span);
  const minY=Math.max(0,o.shoulderY+2-ch),maxY=Math.min(height-ch,Math.max(0,o.headTop-margin));
  if(Math.ceil(minX)>Math.floor(maxX)||Math.ceil(minY)>Math.floor(maxY))throw Error('PORTRAIT_TRACKING_CONSTRAINTS_UNMET');
  const x=Math.max(Math.ceil(minX),Math.min(Math.floor(maxX),Math.round(sx/weight))),y=Math.max(Math.ceil(minY),Math.min(Math.floor(maxY),Math.round(sy/weight)));
  return {frame:o.frame,x,y,width:cw,height:ch,imbalance:Math.abs(2*(x+cw/2-center))/span,eyeLine: o.face?(o.face.eyeCenter[1]-y)/ch:null};
 });
 if(rows.some(r=>r.imbalance>.15))throw Error('PORTRAIT_TRACKING_CONSTRAINTS_UNMET');
 const steps=rows.slice(1).map((r,i)=>Math.hypot(r.x-rows[i].x,r.y-rows[i].y));
 if(Math.max(0,...steps)>Math.min(cw,ch)*.10)throw Error('PORTRAIT_TRACKING_ABRUPT_MOTION');
 return {crop:[rows[0].x,rows[0].y,cw,ch],rows:rows.map(({frame,x,y,width,height})=>({frame,x,y,width,height})),metrics:{mode:eyeLine?'eye_line_and_body':'body_motion',maxShoulderImbalanceRatio:Math.max(...rows.map(r=>r.imbalance)),maxCropStepPixels:Math.max(0,...steps),maxEyeLineDeviation:eyeLine?Math.max(...rows.map(r=>Math.abs(r.eyeLine-.35))):null,eyeLineTarget:.35,eyeLineClampedByHeadroom:eyeLine&&rows.some(r=>Math.abs(r.eyeLine-.35)>.04)}};
}
function cropCommands({track,sourceFrames,sourceHash,step,width,height,name}){
 if(track.source_sha256!==sourceHash||!Array.isArray(track.frames))throw Error('ERR_CROP_TRACK_BINDING');
 const [first,last]=[sourceFrames.start,sourceFrames.end],all=new Map();
 for(const r of track.frames){if(!Number.isSafeInteger(r.frame)||all.has(r.frame)||![r.x,r.y,r.width,r.height].every(Number.isSafeInteger)||r.x<0||r.y<0||r.width<1||r.height<1||r.x+r.width>width||r.y+r.height>height)throw Error('ERR_CROP_TRACK_BOUNDS');all.set(r.frame,r);}
 const rows=[];
 for(let frame=first;frame<last;frame+=step){const row=all.get(frame);if(!row)throw Error('ERR_CROP_TRACK_COVERAGE');rows.push(row);}
 if(rows.some(r=>r.width!==rows[0].width||r.height!==rows[0].height))throw Error('ERR_CROP_TRACK_RESIZING_UNSUPPORTED');
 const rate=sourceFrames.fps.num/sourceFrames.fps.den/step;
 return {crop:rows[0],commands:rows.map((r,i)=>`${Math.max(0,(i-.25)/rate).toFixed(9)} [enter] crop@${name} x ${r.x}, [enter] crop@${name} y ${r.y};`).join('\n')};
}
module.exports={planTracking,cropCommands};
