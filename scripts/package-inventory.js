// Audit path inventory only. Never open packaged datasets or evaluation records.
const REQUIRED_RUNTIME = [
    'package/package.json',
    'package/bin/eme-studio.js',
    'package/bin/eme-studio-mcp.js',
    'package/src/studio/server.js',
    'package/src/studio/export-job.js',
    'package/src/studio/export-supervisor.js',
    'package/src/studio/export-artifacts.js',
    'package/src/studio/render-worker.js',
    'package/src/studio/runtime-check.js',
    'package/src/studio/normalize-image.py',
    'package/src/studio/public/index.html',
    'package/src/studio/public/compositor.js',
    'package/src/renderers/canonical-text-rasterizer.py',
    'package/bin/eme.js',
    'package/bin/eme-mcp.js',
    'package/src/cli/index.js',
    'package/src/ui/server.js',
    'package/src/ui/public/index.html',
    'package/src/ui/public/app.js',
    'package/src/ui/public/index.css',
    'package/src/prompt-core/index.js',
    'package/schema/eme-project.v1.schema.json',
    'package/schema/eme-revision-session.v1.schema.json',
    'package/README.md',
    'package/LICENSE',
  
    'package/src/benchmarks/visual-benchmark-evaluator.js',
    'package/src/decision-fabric/adapter/laya-decision-adapter.js',
    'package/src/decision-fabric/baseline/deterministic-router.js',
    'package/src/decision-fabric/policy/routing-policy.json',
    'package/src/decision-fabric/schemas/eme-router/questions.json',
    'package/src/decision-fabric/schemas/eme-color-mood/questions.json',
    'package/src/decision-fabric/schemas/eme-timeline-arbiter/questions.json',
    'package/src/decision-fabric/artifacts/m6-candidate2-manifest.json',
  ];
const RUNTIME_EXCEPTIONS = new Set([
 // npm retains the README alongside the explicitly shipped tracker helpers.
 'package/experiments/visual-temporal-state/README.md',
 'package/src/benchmarks/visual-benchmark-evaluator.js',
 'package/src/decision-fabric/artifacts/m6-candidate2-manifest.json',
 'package/experiments/visual-temporal-state/src/tracker/proposals.py',
 'package/experiments/visual-temporal-state/src/tracker/kalman.py',
 'package/experiments/visual-temporal-state/src/tracker/camera.py',
 'package/experiments/visual-temporal-state/src/propagation/flow_warper.py',
]);
function forbiddenReason(name) {
 if(typeof name!=='string'||!name.startsWith('package/')||name.includes('\\')||name.split('/').includes('..'))return 'invalid archive path';
 if(RUNTIME_EXCEPTIONS.has(name))return null;
 const parts=name.split('/'),base=parts.at(-1);
 if(parts.some(p=>['tests','__tests__','fixtures','__pycache__','.pytest_cache','.cache','.git','.eme','scratch','artifacts','node_modules'].includes(p)))return 'development or cached artifact';
 if(/^package\/(?:dist|outputs|reports|datasets|training|experiments)\//.test(name))return 'offline or build output';
 if(/^package\/src\/decision-fabric\/(?:data|reports|validation|tools|artifacts)\//.test(name))return 'offline decision-fabric artifact';
 if(/^package\/src\/benchmarks\//.test(name))return 'offline benchmark generator';
 if(/\.(?:jsonl|pyc|pyo|log|tgz|tmp|swp)$/i.test(base)||base==='.DS_Store'||/\.test\.[cm]?js$/.test(base))return 'dataset, cache or temporary file';
 if((base.startsWith('.env')&&!base.endsWith('.example'))||['.authority-key','connection.json','credentials.json'].includes(base)||/\.(?:pem|key)$/.test(base))return 'local credentials';
 return null;
}
function verifyArchiveInventory(entries) {
 if(!Array.isArray(entries)||!entries.length)throw Error('Archive inventory is empty');
 const unique=new Set(entries);if(unique.size!==entries.length)throw Error('Archive inventory contains duplicate paths');
 for(const name of entries){const reason=forbiddenReason(name);if(reason)throw Error(`Excluded ${reason} leaked into runtime tarball: ${name}`);}
 for(const name of REQUIRED_RUNTIME)if(!unique.has(name))throw Error(`Essential production file missing from packaged tarball: ${name}`);
 return {policy:'eme.runtime-package-inventory.v1',file_count:entries.length,required_runtime_files:REQUIRED_RUNTIME.length,retained_runtime_exceptions:[...RUNTIME_EXCEPTIONS].filter(name=>unique.has(name)),checked_exclusions:['nested Python caches','JSONL datasets','decision-fabric data/reports/validation/tools','offline benchmark generators','test/fixture/scratch/build outputs','local credential filenames']};
}
module.exports={verifyArchiveInventory,forbiddenReason,REQUIRED_RUNTIME,RUNTIME_EXCEPTIONS};
