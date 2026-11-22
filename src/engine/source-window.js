/** Available source handles are evidence, not a guessed extension of a clip. */
const TICKS=120000;
function fail(message,code='SOURCE_RANGE_OUT_OF_BOUNDS'){throw Object.assign(new Error(message),{code});}
function durationTicks(asset){
 const explicit=asset?.metadata?.durationTicks??asset?.durationTicks;
 if(explicit!==undefined){if(!Number.isSafeInteger(explicit)||explicit<=0)fail('Source duration ticks must be a positive safe integer','SOURCE_DURATION_INVALID');return explicit;}
 const seconds=asset?.metadata?.duration;
 if(seconds===undefined){
  // Existing native portrait analysis can prove a CFR source endpoint even
  // when a generic duration field is absent. Only accept source-bound evidence.
  const ev=asset?.metadata?.portraitEvidence;
  if(ev && typeof asset.sha256==='string' && /^[a-f0-9]{64}$/i.test(asset.sha256) && ev.sourceSha256===asset.sha256 && ev.variableFrameRate===false && ev.coordinateSpace==='source_pixels' && ev.width===asset.metadata.dimensions?.width && ev.height===asset.metadata.dimensions?.height && [ev.frameCount,ev.fps?.num,ev.fps?.den].every(v=>Number.isSafeInteger(v)&&v>0)){
   const ticks=BigInt(ev.frameCount)*120000n*BigInt(ev.fps.den)/BigInt(ev.fps.num);
   if(ticks>0n&&ticks<=BigInt(Number.MAX_SAFE_INTEGER))return Number(ticks);
   fail('Decoded source duration exceeds the exact tick range','SOURCE_DURATION_INVALID');
  }
  return null;
 }
 const ticks=Math.floor(seconds*TICKS);
 if(typeof seconds!=='number'||!Number.isFinite(seconds)||seconds<=0||!Number.isSafeInteger(ticks)||ticks<=0)fail('Source duration seconds must be finite, positive and within the exact tick range','SOURCE_DURATION_INVALID');
 return ticks;
}
function validateWindow(project,clip,start,end,code='SOURCE_RANGE_OUT_OF_BOUNDS'){
 const asset=(project.assets||[]).find(a=>a.id===clip.source?.assetId);
 if(!asset)fail('Source asset is unavailable',code);
 const duration=durationTicks(asset),oldStart=clip.source?.trimInTick??0,oldEnd=clip.source?.trimOutTick??oldStart+clip.durationTicks;
 const min=duration===null?oldStart:0,max=duration===null?oldEnd:duration;
 if(![start,end,min,max].every(Number.isSafeInteger)||start<0||end<=start||min<0||max<=min||start<min||end>max)
  fail(duration===null?'No source handles exist beyond the current verified clip window':'Retiming would exceed the available source range',code);
 return{start,end,min,max,durationTicks:duration};
}
module.exports={durationTicks,validateWindow};
