/** Lossless gray mask sequences; bounded memory and compressed on disk. */
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const Masks=require('../engine/layer-mask');
const MAX_FRAMES=18000,MAX_PIXEL_EVALUATIONS=2147483648;
const crcTable=Array.from({length:256},(_,v)=>{for(let i=0;i<8;i++)v=(v&1)?0xedb88320^(v>>>1):v>>>1;return v>>>0;});
function crc(bytes){let v=0xffffffff;for(const b of bytes)v=crcTable[(v^b)&255]^(v>>>8);return (v^0xffffffff)>>>0;}
function chunk(name,bytes){const type=Buffer.from(name),length=Buffer.alloc(4),checksum=Buffer.alloc(4);length.writeUInt32BE(bytes.length);checksum.writeUInt32BE(crc(Buffer.concat([type,bytes])));return Buffer.concat([length,type,bytes,checksum]);}
function grayPng(alpha,width,height){
 const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=0;
 const rows=Buffer.alloc((width+1)*height);for(let y=0;y<height;y++)rows.set(alpha.subarray(y*width,(y+1)*width),y*(width+1)+1);
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',zlib.deflateSync(rows,{level:3})),chunk('IEND',Buffer.alloc(0))]);
}
function rasterizeSequence({clip,animations,width,height,fps,directory}){
 const tracks=(animations||[]).filter(a=>a.clipId===clip.id&&Masks.isMaskProperty(a.property));
 if(!tracks.length)throw Error('MASK_SEQUENCE_REQUIRES_ANIMATION');
 const seen=new Set();for(const a of tracks){if(seen.has(a.property))throw Error('DUPLICATE_MASK_ANIMATION');seen.add(a.property);Masks.validateAnimation(clip.properties?.layer_mask,a.property,a.keyframes,clip.durationTicks);}
 const step=120000*fps.denominator/fps.numerator,first=Math.ceil(clip.startTick/step),last=Math.ceil((clip.startTick+clip.durationTicks)/step),count=last-first;
 if(!Number.isSafeInteger(count)||count<1||count>MAX_FRAMES||width*height*count>MAX_PIXEL_EVALUATIONS)throw Error('MASK_SEQUENCE_LIMIT: reduce resolution/duration; maximum 18000 frames and 2^31 sampled pixels per animated mask');
 fs.mkdirSync(directory);const reused=new Map();let bytes=0,uniqueFrames=0;
 for(let frame=0;frame<count;frame++){
  const offsetTick=Math.round((frame+first)*step)-clip.startTick,mask=Masks.evaluateMask(clip.properties.layer_mask,tracks,clip.id,offsetTick),key=JSON.stringify(mask),file=path.join(directory,String(frame).padStart(8,'0')+'.png');
  if(reused.has(key)){fs.linkSync(reused.get(key),file);continue;}
  const png=grayPng(Masks.rasterizeAlpha(mask,width,height),width,height);fs.writeFileSync(file,png);reused.set(key,file);bytes+=png.length;uniqueFrames++;
 }
 return{inputPath:path.join(directory,'%08d.png'),frames:count,uniqueFrames,compressedBytes:bytes,firstGlobalFrame:first,clock:'round(globalFrame * 120000 * fps.denominator / fps.numerator) - clip.startTick'};
}
module.exports={rasterizeSequence,MAX_FRAMES,MAX_PIXEL_EVALUATIONS};
