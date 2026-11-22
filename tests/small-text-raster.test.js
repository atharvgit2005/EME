const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path'),{spawnSync}=require('child_process'),G=require('../src/renderers/graphic-rasterizer');
test('valid tiny fractional text renders on actual font without a FreeType division-by-zero crash',t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'eme-tiny-font-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));for(const size of[1,6,6.5,7,10,10.5]){const outputDir=path.join(dir,String(size));fs.mkdirSync(outputDir);const clip={id:'tiny',type:'text',durationTicks:120000,typography:{text:'LABEL',fontSize:size,color:'#ffffff',textAlign:'center'}},font=G.resolveFont(clip,new Map()),r=G.rasterizeGraphic({clip,canvas:{width:96,height:64},fps:{numerator:30,denominator:1},outputDir,font});assert(r.bounds.width>0&&r.bounds.height>0);assert(r.bounds.x>=0&&r.bounds.y>=0&&r.bounds.x+r.bounds.width<=96&&r.bounds.y+r.bounds.height<=64);const run=spawnSync('python3',['-c','from PIL import Image; import sys; im=Image.open(sys.argv[1]); assert im.size==(96,64); assert im.mode=="RGBA"; assert im.getchannel("A").getextrema()[0]==0',r.inputPath]);assert.equal(run.status,0,String(run.stderr));}});
test('tiny multiline fallback retains four canvas pixels of line spacing',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'eme-tiny-lines-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const clip={id:'tiny-lines',type:'text',durationTicks:120000,typography:{text:'H\nH',fontSize:6.5,color:'#ffffff',textAlign:'center'}};
 const font=G.resolveFont(clip,new Map()),r=G.rasterizeGraphic({clip,canvas:{width:96,height:64},fps:{numerator:30,denominator:1},outputDir:dir,font});
 const run=spawnSync('python3',['-c',`from PIL import Image
import sys,json
im=Image.open(sys.argv[1]).getchannel('A')
rows=[y for y in range(im.height) if max(im.crop((0,y,im.width,y+1)).getdata())>=32]
groups=[]
for y in rows:
 if not groups or y>groups[-1][-1]+1: groups.append([])
 groups[-1].append(y)
assert len(groups)==2, groups
centres=[sum(g)/len(g) for g in groups]
# Helvetica's 6.5px H raster has a ~6px baseline advance, plus the
# canonical 4px multiline spacing. An unscaled fallback gives ~7px.
assert 9<=centres[1]-centres[0]<=12, (groups,centres)
print(json.dumps({'occupiedRows':groups,'lineAdvance':centres[1]-centres[0]}))`,r.inputPath]);
 assert.equal(run.status,0,String(run.stderr));
});
