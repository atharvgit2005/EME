#!/usr/bin/env node

/**
 * Editing Mechanics Engine (EME) - Production Release Packaging Script
 *
 * Implements Phase PF-11 Stage 3 Gate B & Gate C:
 * 1. Validates runtime environment and external prerequisites (Node >=20.20.1, FFmpeg filters, FFprobe and Python/Pillow).
 * 2. Packs clean, production-only distribution tarball into an isolated output directory via npm pack.
 * 3. Audits actual archive paths against explicit offline-data, cache, test and credential exclusions.
 * 4. Generates immutable release manifest: dist/release-manifest.json.
 * 5. Generates standalone sha256 checksum: dist/<package-name>-<version>.tgz.sha256.
 * 6. Independently verifies archive integrity and contents.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync, execSync } = require('child_process');

function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function getGitCommit(repoRoot) {
  try {
    return execSync('git rev-parse HEAD', { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch (e) {
    return 'uncommitted-snapshot';
  }
}


function packageRelease(options = {}) {
  const repoRoot = path.resolve(__dirname, '..');
  const defaultDist=path.join(repoRoot,'dist');
  if(!options.distDir)fs.mkdirSync(defaultDist,{recursive:true});
  const distDir=options.distDir?path.resolve(options.distDir):fs.mkdtempSync(path.join(defaultDist,'review-'));
  fs.mkdirSync(distDir, { recursive: true });

  const pkgPath = path.join(repoRoot, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const expectedTarball=pkg.name.replace(/^@/,'').replace(/\//g,'-')+'-'+pkg.version+'.tgz';
  if(['release-manifest.json',expectedTarball,expectedTarball+'.sha256'].some(name=>fs.existsSync(path.join(distDir,name))))throw new Error('Release artifacts already exist in this directory. Use a fresh distDir; existing builds are never overwritten.');

  console.log('=================================================================');
  console.log(`  EME Production Release Packaging — v${pkg.version}`);
  console.log('=================================================================\n');

  // 1. Environment & Prerequisites Verification
  console.log('[1/4] Verifying runtime environment and tools...');
  const runtime=require('../src/studio/runtime-check').checkRuntime();
  const missing=Object.entries(runtime.checks).filter(([,v])=>!v.available);
  if(missing.length)throw new Error('Missing runtime prerequisites: '+missing.map(([k,v])=>k+' ('+v.detail+')').join('; '));
  for(const [name,check]of Object.entries(runtime.checks))console.log('  ✔ '+name+': '+check.detail);
  const ffmpegInfo={version:runtime.checks.ffmpeg.detail},ffprobeInfo={version:runtime.checks.ffprobe.detail};

  // 2. Schema Integrity Verification
  console.log('\n[2/4] Validating canonical schemas...');
  const schemaDir = path.join(repoRoot, 'schema');
  const requiredSchemas = [
    'eme-project.v1.schema.json',
    'eme-revision-session.v1.schema.json',
    'eme-delivery-manifest.v1.schema.json',
    'eme-media-qa-report.v1.schema.json',
    'eme-render-job.v1.schema.json',
    'eme-candidate-set.v1.schema.json',
    'eme-operation-plan.v1.schema.json'
  ];
  for (const s of requiredSchemas) {
    const sp = path.join(schemaDir, s);
    if (!fs.existsSync(sp)) {
      throw new Error(`Required canonical schema missing: ${s}`);
    }
    JSON.parse(fs.readFileSync(sp, 'utf8')); // validate json syntax
  }
  console.log(`  ✔ All ${requiredSchemas.length} canonical schemas verified syntactically valid.`);

  // 3. Clean Build & Tarball Packaging via npm pack
  console.log('\n[3/4] Packaging clean release tarball via npm pack...');
  const packCmd = spawnSync('npm', ['pack', '--ignore-scripts', '--pack-destination', distDir], {
    cwd: repoRoot,
    encoding: 'utf8'
  });
  if (packCmd.status !== 0) {
    throw new Error(`npm pack failed: ${packCmd.stderr}`);
  }

  const packedLines = (packCmd.stdout || '').trim().split('\n');
  const tarballFilename = packedLines[packedLines.length - 1].trim();
  const tarballPath = path.join(distDir, tarballFilename);

  if (!fs.existsSync(tarballPath)) {
    throw new Error(`Expected packaged tarball not found at ${tarballPath}`);
  }

  const stat = fs.statSync(tarballPath);
  const tarballSha256 = computeFileSha256(tarballPath);
  console.log(`  ✔ Package created: ${tarballFilename}`);
  console.log(`  ✔ Byte size: ${stat.size} bytes (${(stat.size / 1024).toFixed(1)} KB)`);
  console.log(`  ✔ SHA-256: ${tarballSha256}`);

  // Inspect actual tar entries before a manifest can claim a verified release.
  const tarListRes = spawnSync('tar', ['-tf', tarballPath], { encoding: 'utf8' });
  if (tarListRes.status !== 0) throw new Error(`Failed to list tarball contents: ${tarListRes.stderr}`);
  const fileList = tarListRes.stdout.split('\n').filter(Boolean);
  const inventory = require('./package-inventory').verifyArchiveInventory(fileList);
  console.log(`  ✔ ${inventory.file_count} archive entries passed the runtime inventory policy.`);
  console.log('  ✔ No paths matching the declared dataset, offline evaluation, cache or credential exclusions.');
  console.log(`  ✔ Retained ${inventory.retained_runtime_exceptions.length} explicitly identified runtime support files in otherwise excluded directories.`);

  // 4. Standalone Checksum & Release Manifest
  console.log('\n[4/4] Generating release manifest and standalone checksum...');
  const checksumFilename = `${tarballFilename}.sha256`;
  const checksumPath = path.join(distDir, checksumFilename);
  fs.writeFileSync(checksumPath, `${tarballSha256}  ${tarballFilename}\n`, 'utf8');
  console.log(`  ✔ Standalone checksum saved to: ${checksumFilename}`);

  const gitCommit = getGitCommit(repoRoot);
  const manifest = {
    schema_version: '1.0.0',
    release_name: pkg.name,
    version: pkg.version,
    git_commit: gitCommit,
    build_timestamp: new Date().toISOString(),
    runtime_compatibility: {
      node: '>=20.20.1',
      platform: `${process.platform}-${process.arch}`,
      ffmpeg_version: ffmpegInfo.version,
      ffprobe_version: ffprobeInfo.version,
      ffmpeg_required_filters: runtime.checks.ffmpegFilters.required,
      ffmpeg_required_formats: runtime.checks.ffmpegFormats,
      python_pillow: runtime.checks.pythonPillow.detail,
      observed_runtime: runtime
    },
    schema_versions: {
      'eme-project': '1.0.0',
      'eme-revision-session': '1.0.0',
      'eme-delivery-manifest': '1.0.0',
      'eme-media-qa-report': '1.0.0',
      'eme-render-job': '1.0.0',
      'eme-candidate-set': '1.0.0',
      'eme-operation-plan': '1.0.0'
    },
    archive_inventory: inventory,
    package_artifact: {
      filename: tarballFilename,
      path: tarballFilename,
      path_base: "manifest_directory",
      size_bytes: stat.size,
      sha256: tarballSha256
    },
    dependencies: {
      runtime_npm_packages: Object.keys(pkg.dependencies||{}).length,
      description: 'Node runtime uses core modules. Native media and image/text processing also require the external executables and Python modules listed here.',
      external_required: ['Node >=20.20.1','ffmpeg with colorspace and lut3d filters','ffprobe','python3 with Pillow Image, ImageFont, ImageCms and LittleCMS2'],
      optional: ['Separately configured body, scene and gaze analysis runtimes','HyperFrames execution runtime when using the reference renderer']
    },
    included_surfaces: [
      'bin/eme-studio.js (Studio, runtime doctor and bounded export lifecycle)',
      'bin/eme-studio-mcp.js (IDE proposal interface)',
      'src/studio/ (Native editor, preview, media normalization and export jobs)',
      'src/renderers/ (Canonical FFmpeg rendering, QA, color and text)',
      'bin/eme.js (Command Line Interface)',
      'bin/eme-mcp.js (Model Context Protocol stdio server)',
      'src/ui/server.js (Visual Control Surface HTTP backend & API)',
      'src/ui/public/ (Visual Control Surface single-page frontend)',
      'schema/ (Canonical JSON schemas)'
    ]
  };

  const manifestPath = path.join(distDir, 'release-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  console.log(`  ✔ Release manifest saved to: release-manifest.json`);

  console.log('\n=================================================================');
  console.log('  ✅ PRODUCTION PACKAGING COMPLETE AND VERIFIED');
  console.log(`  Artifact: ${tarballPath}`);
  console.log(`  SHA-256:  ${tarballSha256}`);
  console.log('=================================================================\n');

  return {
    success: true,
    tarballPath,
    tarballFilename,
    tarballSha256,
    sizeBytes: stat.size,
    manifestPath,
    checksumPath,
    manifest
  };
}

if (require.main === module) {
  try {
    const index=process.argv.indexOf('--dist-dir');
    if(index>=0&&!process.argv[index+1])throw Error('--dist-dir requires a directory');
    packageRelease(index>=0?{distDir:process.argv[index+1]}:{});
  } catch (err) {
    console.error(`\n❌ Packaging Error: ${err.message}`);
    process.exit(1);
  }
}

module.exports = { packageRelease };
