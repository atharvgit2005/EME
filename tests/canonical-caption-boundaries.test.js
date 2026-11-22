const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {OperationExecutor} = require('../src/engine/operations');
const {CanonicalNativeAdapter} = require('../src/renderers/canonical-native');
const {digest} = require('../src/creative/execution-record');

for(const [numerator,denominator] of [[30,1],[15,1],[30000,1001]]) {
const frameTicks=120000*denominator/numerator;
test(`caption overlays occupy every scheduled frame at ${numerator}/${denominator} fps, including adjacent and one-frame cues`, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eme-caption-clock-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  let p = {};
  const op = (type, params) => {
    const result = OperationExecutor.execute(p, {type, params});
    assert.equal(result.success, true, result.error);
    p = result.project;
  };
  op('create_project', {id:'caption-clock',width:160,height:120,fps:{numerator,denominator},durationTicks:300*frameTicks,backgroundColor:'#000000'});
  op('add_track', {id:'captions',kind:'visual',zIndex:1});
  const cues = [[31,65,'#ffffff'],[65,66,'#ff0000'],[248,286,'#ffffff'],[286,287,'#ff0000']];
  cues.forEach(([start,end,color], i) => op('insert_clip', {
    id:`cue-${i}`,trackId:'captions',type:'text',startTick:start*frameTicks,durationTicks:(end-start)*frameTicks,
    typography:{text:'CAPTION',fontSize:18,color}
  }));
  const stagingDir = path.join(root,'stage');fs.mkdirSync(stagingDir);
  const outputPath = path.join(root,'render.mp4');
  CanonicalNativeAdapter.render({snapshot:{project:p,assets:[],provenance:{snapshot_sha256:digest(p)}},stagingDir,outputPath});
  const decoded = spawnSync('ffmpeg',['-v','error','-i',outputPath,'-f','rawvideo','-pix_fmt','rgb24','-'],{maxBuffer:32*1024*1024});
  assert.equal(decoded.status,0,String(decoded.stderr));
  const size=160*120*3;assert.equal(decoded.stdout.length,300*size);
  for(let n=0;n<300;n++) {
    let white=0,red=0;const bytes=decoded.stdout.subarray(n*size,(n+1)*size);
    for(let i=0;i<bytes.length;i+=3) {
      if(bytes[i]>180&&bytes[i+1]>180&&bytes[i+2]>180) white++;
      if(bytes[i]>150&&bytes[i+1]<70&&bytes[i+2]<70) red++;
    }
    const expected = cues.find(([start,end]) => n>=start&&n<end)?.[2];
    assert.equal(white>10,expected==='#ffffff',`white caption at frame ${n}`);
    assert.equal(red>10,expected==='#ff0000',`red caption at frame ${n}`);
  }
});

}
