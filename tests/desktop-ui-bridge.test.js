const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DESKTOP_DIR = path.resolve(__dirname, '../../desktop');
const DIST_DIR = path.join(DESKTOP_DIR, 'dist');

test('Desktop build artifacts exist and have proper integrity', () => {
  assert.ok(fs.existsSync(DIST_DIR), 'dist directory should exist');
  const indexHtml = fs.readFileSync(path.join(DIST_DIR, 'index.html'), 'utf-8');
  assert.match(indexHtml, /<div id="root">/i, 'index.html should have #root mounting point');
  assert.match(indexHtml, /EME — Editing Mechanics Engine/i, 'index.html should have proper title');

  // Verify assets generated
  const assetsDir = path.join(DIST_DIR, 'assets');
  assert.ok(fs.existsSync(assetsDir), 'assets directory should exist');
  const files = fs.readdirSync(assetsDir);
  const cssFile = files.find(f => f.endsWith('.css'));
  const jsFile = files.find(f => f.endsWith('.js'));
  assert.ok(cssFile, 'A CSS bundle must be emitted');
  assert.ok(jsFile, 'A JS bundle must be emitted');

  const cssContent = fs.readFileSync(path.join(assetsDir, cssFile), 'utf-8');
  // Verify design tokens are compiled into CSS
  assert.ok(cssContent.includes('#121417') || cssContent.includes('rgb(18 20 23)'), 'Canvas color #121417 present in CSS');
  assert.ok(cssContent.includes('#e5fb5c') || cssContent.includes('rgb(229 251 92)'), 'Lime accent #e5fb5c present in CSS');
});

test('Desktop components strip decorative frames and use true app layout', () => {
  const appTsx = fs.readFileSync(path.join(DESKTOP_DIR, 'src/App.tsx'), 'utf-8');
  assert.doesNotMatch(appTsx, /macbook/i, 'App.tsx must not contain outer decorative macbook frame');
  assert.match(appTsx, /<Home/i, 'App.tsx must mount Home view');
  assert.match(appTsx, /<Editor/i, 'App.tsx must mount Editor view');

  const editorTsx = fs.readFileSync(path.join(DESKTOP_DIR, 'src/editor/Editor.tsx'), 'utf-8');
  assert.match(editorTsx, /<TopBar/i, 'Editor.tsx must contain TopBar');
  assert.match(editorTsx, /<Timeline/i, 'Editor.tsx must contain Timeline');
  assert.match(editorTsx, /<Viewer/i, 'Editor.tsx must contain Viewer');
  assert.match(editorTsx, /<Inspector/i, 'Editor.tsx must contain Inspector');
  assert.match(editorTsx, /<MediaPool/i, 'Editor.tsx must contain MediaPool');
  assert.match(editorTsx, /<Assistant/i, 'Editor.tsx must contain Assistant');
});

test('Desktop API bridge connects with EME Studio REST endpoints', async () => {
  const PORT = 4720;
  try {
    const rootRes = await fetch(`http://127.0.0.1:${PORT}/`);
    const rootHtml = await rootRes.text();
    const tokenMatch = /name="eme-review"\s+content="([a-f0-9]+)"/.exec(rootHtml);
    const token = tokenMatch ? tokenMatch[1] : '';

    const res = await fetch(`http://127.0.0.1:${PORT}/api/projects`);
    assert.equal(res.status, 200, 'GET /api/projects must return 200');
    const body = await res.json();
    assert.ok(Array.isArray(body.projects), 'Must return projects array');
    assert.ok(body.projects.length >= 1, 'Should have at least 1 project');

    // Test project creation via API
    const createRes = await fetch(`http://127.0.0.1:${PORT}/api/projects/create`, {
      method: 'POST',
      headers: {
        Origin: `http://127.0.0.1:${PORT}`,
        'X-EME-Review': token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        title: 'Desktop Integration Test Project',
        width: 1080,
        height: 1920,
        fps: 30,
        durationSeconds: 15
      })
    });
    assert.equal(createRes.status, 201, 'POST /api/projects/create must return 201');
    const createData = await createRes.json();
    assert.ok(createData.project?.id, 'New project must have an ID');
    const newId = createData.project.id;

    // Test project duplication
    const dupRes = await fetch(`http://127.0.0.1:${PORT}/api/projects/duplicate`, {
      method: 'POST',
      headers: {
        Origin: `http://127.0.0.1:${PORT}`,
        'X-EME-Review': token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ projectId: newId, title: 'Desktop Test Project (Copy)' })
    });
    assert.equal(dupRes.status, 200, 'POST /api/projects/duplicate must return 200');
    const dupData = await dupRes.json();
    const dupId = dupData.project.id;

    // Cleanup created test projects
    await fetch(`http://127.0.0.1:${PORT}/api/projects/delete`, {
      method: 'POST',
      headers: {
        Origin: `http://127.0.0.1:${PORT}`,
        'X-EME-Review': token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ projectId: newId })
    });
    await fetch(`http://127.0.0.1:${PORT}/api/projects/delete`, {
      method: 'POST',
      headers: {
        Origin: `http://127.0.0.1:${PORT}`,
        'X-EME-Review': token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ projectId: dupId })
    });
  } catch (err) {
    if (err.cause?.code === 'ECONNREFUSED') {
      console.warn('EME Studio daemon is not reachable on port 4720; skipping live network check');
    } else {
      throw err;
    }
  }
});
