const {spawnSync}=require('node:child_process');
function probe(command,args){const r=spawnSync(command,args,{encoding:'utf8',timeout:8000,maxBuffer:1024*1024});return{available:r.status===0,detail:(r.status===0?r.stdout||r.stderr:r.error?.message||r.stderr||'Command failed').trim().split('\n')[0].slice(0,300)};}
function nodeSupported(version){const v=String(version).replace(/^v/,'').split('.').map(Number);return v.length>=3&&v.every(Number.isInteger)&&(v[0]>20||(v[0]===20&&(v[1]>20||(v[1]===20&&v[2]>=1))));}
function checkRuntime(){
 const node={available:nodeSupported(process.versions.node),detail:process.version};
 const {EnvironmentResolver}=require('../engine/environment');
 const ffmpegCommand=EnvironmentResolver.resolveFfmpeg()||'ffmpeg',ffprobeCommand=EnvironmentResolver.resolveFfprobe()||'ffprobe';
 const ffmpeg={...probe(ffmpegCommand,['-version']),executable:ffmpegCommand},ffprobe={...probe(ffprobeCommand,['-version']),executable:ffprobeCommand};
 const filters=spawnSync(ffmpegCommand,['-hide_banner','-filters'],{encoding:'utf8',timeout:8000,maxBuffer:4*1024*1024});
 const filterText=filters.stdout||'';
 const ffmpegFilters={available:filters.status===0&&['colorspace','lut3d','gblur','premultiply','unpremultiply'].every(name=>new RegExp('\\s'+name+'\\s').test(filterText)),required:['colorspace','lut3d','gblur','premultiply','unpremultiply'],detail:'Native color and Gaussian blur filters'};
 const encoders=spawnSync(ffmpegCommand,['-hide_banner','-encoders'],{encoding:'utf8',timeout:8000,maxBuffer:4*1024*1024});
 const pixels=spawnSync(ffmpegCommand,['-hide_banner','-pix_fmts'],{encoding:'utf8',timeout:8000,maxBuffer:4*1024*1024});
 const has=(text,name)=>new RegExp('\\s'+name+'\\s').test(text||'');
 const ffmpegFormats={available:encoders.status===0&&pixels.status===0&&['libx264','aac','pcm_s24le'].every(n=>has(encoders.stdout,n))&&['rgba','gbrapf32le','yuv444p','yuv420p'].every(n=>has(pixels.stdout,n)),requiredEncoders:['libx264','aac','pcm_s24le'],requiredPixelFormats:['rgba','gbrapf32le','yuv444p','yuv420p'],detail:'Canonical output codecs and working/output pixel formats'};
 const pythonPillow=probe('python3',['-c','import sys,PIL; from PIL import Image,ImageFont,ImageCms,features; assert features.check("littlecms2"),"Pillow needs LittleCMS2"; print("Python "+sys.version.split()[0]+"; Pillow "+PIL.__version__+"; font and color-management modules available")']);
 return{coreReady:node.available&&ffmpeg.available&&ffprobe.available&&ffmpegFilters.available&&ffmpegFormats.available,imageAndTextReady:pythonPillow.available,checks:{node,ffmpeg,ffprobe,ffmpegFilters,ffmpegFormats,pythonPillow},requirements:{core:'Node >=20.20.1, ffmpeg and ffprobe on PATH; FFmpeg colorspace, lut3d, gblur, premultiply and unpremultiply filters; gbrapf32le float-alpha pixel format',imageAndText:'python3 with Pillow (PIL Image, ImageFont and ImageCms); required for still-image normalization, native text and generated sample artwork',optional:'Body/scene tracking uses separately configured analysis runtimes; this check does not claim those are installed.'}};
}
module.exports={checkRuntime,nodeSupported};
