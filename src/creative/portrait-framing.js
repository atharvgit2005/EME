// Geometry planning from observed outer shoulder edges. No case IDs, model
// response repair, identity inference, or guessed hidden shoulders.
function planPortrait({ width, height, target = [270,480], observations, interval, marginRatio = 0.08, maxImbalanceRatio = 0.15, preserveShoulders = false, zoom = 1 }) {
  if (![width,height,...target].every(n=>Number.isSafeInteger(n)&&n>0) || target.length!==2) throw Error('INVALID_DIMENSIONS');
  if (![marginRatio,maxImbalanceRatio].every(n=>Number.isFinite(n)&&n>=0&&n<=1)) throw Error('INVALID_TOLERANCE');
  if(!Number.isFinite(zoom)||zoom<1)throw Error('INVALID_ZOOM');
  const [start,end]=interval;
  if (!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start) throw Error('INVALID_INTERVAL');
  const seen=new Set();
  for(const f of observations) {
    if(!Number.isSafeInteger(f.frame)||f.frame<start||f.frame>=end||seen.has(f.frame))throw Error('INVALID_OBSERVATION_FRAME');
    seen.add(f.frame);
  }
  const valid=f=>Number.isFinite(f.left)&&Number.isFinite(f.right)&&f.left>=0&&f.right<=width&&f.right>f.left&&Number.isFinite(f.headTop)&&f.headTop>=0&&f.headTop<height&&f.confidence>=.65;
  if(seen.size!==end-start || observations.some(f=>!valid(f)))return {status:'needs_body_observations',crop:null,fit:null,reason:'Every requested frame needs observed left and right shoulder edges and head top.'};
  const centers=observations.map(f=>(f.left+f.right)/2).sort((a,b)=>a-b);
  const center=centers[Math.floor(centers.length/2)];
  const minLeft=Math.min(...observations.map(f=>f.left-(f.right-f.left)*marginRatio));
  const maxRight=Math.max(...observations.map(f=>f.right+(f.right-f.left)*marginRatio));
  const desiredWidth=2*Math.max(center-minLeft,maxRight-center);
  const gcd=(a,b)=>b?gcd(b,a%b):a;const g=gcd(...target),rw=target[0]/g,rh=target[1]/g;
  const k=Math.floor(Math.min(width/rw,height/rh)/zoom);if(k<1)throw Error('CROP_TOO_SMALL');let cw=k*rw,ch=k*rh;
  let fit='crop';
  if(preserveShoulders && desiredWidth>cw) {cw=Math.ceil(desiredWidth/2)*2;ch=height;fit='contain_blur';}
  if(cw>width)return {status:'source_cannot_supply_requested_margins',crop:null,fit:null};
  const x=Math.max(0,Math.min(width-cw,Math.round(center-cw/2)));
  const minTop=Math.min(...observations.map(f=>f.headTop));
  const y=Math.max(0,Math.min(height-ch,Math.floor(minTop-.04*ch)));
  const metrics=observations.map(f=>({frame:f.frame,leftClearance:f.left-x,rightClearance:x+cw-f.right,
    imbalance:Math.abs((f.left-x)-(x+cw-f.right))/(f.right-f.left),headRetained:f.headTop>=y}));
  const maxImbalance=Math.max(...metrics.map(m=>m.imbalance));
  const bothVisible=metrics.every(m=>m.leftClearance>=0&&m.rightClearance>=0&&m.headRetained);
  return {status: maxImbalance>maxImbalanceRatio ? 'needs_motion_reframe' : preserveShoulders&&!bothVisible ? 'constraints_unmet' : 'body_balanced',
    crop:[x,y,cw,ch],fit,bodyCenter: center,requiredShoulderWidth:desiredWidth,
    metrics:{observedFrames:metrics.length,maxShoulderImbalanceRatio:maxImbalance,bothShouldersVisible:bothVisible,minLeftClearance:Math.min(...metrics.map(m=>m.leftClearance)),minRightClearance:Math.min(...metrics.map(m=>m.rightClearance))},
    evidenceLimit:'Geometry is only as reliable as the supplied observed shoulder edges. Head and body confidence are separate from creative approval.'};
}
module.exports={planPortrait};
