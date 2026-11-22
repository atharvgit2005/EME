/** Preserve exact, hash-bound portrait frame intervals across editorial slices. */
function fail(message){throw Object.assign(new Error(message),{code:'REVALIDATE_REFRAMING_REQUIRED'});}
function rebind(project,original,next){
 const binding=original.properties?.reframing?.source_frame_range;if(!binding)return;
 const asset=project.assets?.find(a=>a.id===original.source?.assetId),fps=binding.fps;
 if(next.source?.assetId!==original.source?.assetId||!asset?.sha256||binding.source_sha256!==asset.sha256||![fps?.num,fps?.den].every(n=>Number.isSafeInteger(n)&&n>0)||![binding.start,binding.end].every(Number.isSafeInteger)||binding.start<0||binding.end<=binding.start)fail('Source frame evidence is invalid; reframe the clip again.');
 const frameAt=tick=>{if(!Number.isSafeInteger(tick)||tick<0)fail('Reframed source times must be nonnegative safe integer ticks.');const n=BigInt(tick)*BigInt(fps.num),d=120000n*BigInt(fps.den);if(n%d)fail('The edit does not land on an exact measured source frame.');const f=n/d;if(f>BigInt(Number.MAX_SAFE_INTEGER))fail('Source frame exceeds the exact range.');return Number(f);};
 const oldIn=original.source.trimInTick??0,oldOut=original.source.trimOutTick??oldIn+original.durationTicks;
 if(frameAt(oldIn)!==binding.start||frameAt(oldOut)!==binding.end)fail('Existing source frame evidence no longer matches the clip; reframe it again.');
 const start=frameAt(next.source.trimInTick??0),end=frameAt(next.source.trimOutTick??((next.source.trimInTick??0)+next.durationTicks));if(end<=start)fail('Reframed source interval must be positive.');
 const track=original.properties.reframing.crop_track;
 if(track){
  if(track.source_sha256!==asset.sha256||!Array.isArray(track.frames))fail('Crop tracking is not bound to this source.');
  const rows=new Map(track.frames.map(r=>[r.frame,r]));const output=project.timebase.fps,step=fps.num*output.denominator/(fps.den*output.numerator);
  if(!Number.isSafeInteger(step)||step<1||(end-start)%step||(end-start)/step>2000000)fail('Crop tracking requires a supported exact frame cadence.');
  for(let frame=start;frame<end;frame+=step)if(!rows.has(frame))fail('The requested source interval has no verified crop tracking; reframe it again.');
 }else if(start<binding.start||end>binding.end)fail('The requested source interval extends beyond the verified framing; reframe it again.');
 next.properties.reframing.source_frame_range={...binding,start,end};
}
module.exports={rebind};
