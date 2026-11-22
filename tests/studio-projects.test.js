const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const { StudioServer } = require("../src/studio/server.js");

async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "eme-studio-proj-test-"));
  const server = await new StudioServer({ port: 0, root }).start();
  t.after(() => server.close());
  const html = await (await fetch(server.origin)).text();
  const token = /name="eme-review" content="([a-f0-9]+)"/.exec(html)[1];
  const request = async (route, body, extra = {}) => {
    const response = await fetch(server.origin + route, {
      method: body === undefined ? "GET" : "POST",
      headers:
        body === undefined
          ? { ...extra }
          : {
              Origin: server.origin,
              "X-EME-Review": token,
              "Content-Type": "application/json",
              ...extra,
            },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };
  return { root, server, token, request };
}

test("Projects management API supports listing, creation, switching, duplication, deletion and download", async (t) => {
  const f = await setup(t);

  // 1. Initial listing has at least the default project
  const initial = await f.request("/api/projects");
  assert.equal(initial.status, 200);
  assert.ok(Array.isArray(initial.body.projects));
  assert.ok(initial.body.projects.length >= 1);
  const defaultProj = initial.body.projects.find((p) => p.active);
  assert.ok(defaultProj, "Default active project exists");
  assert.equal(defaultProj.id, initial.body.activeId);

  // 2. Create a new vertical reel project
  const created = await f.request("/api/projects/create", {
    title: "Vertical Social Reel",
    width: 1080,
    height: 1920,
    fps: 30,
    durationSeconds: 15,
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.project.title, "Vertical Social Reel");
  assert.equal(created.body.project.canvas.width, 1080);
  assert.equal(created.body.project.canvas.height, 1920);
  assert.equal(created.body.project.canvas.aspectRatio, "9:16");
  assert.equal(created.body.project.timebase.durationSeconds, 15);
  assert.equal(created.body.project.active, true);

  // 3. List again to verify new project is included and active
  const listAfterCreate = await f.request("/api/projects");
  assert.equal(listAfterCreate.status, 200);
  assert.equal(listAfterCreate.body.activeId, created.body.project.id);
  assert.ok(listAfterCreate.body.projects.some((p) => p.id === created.body.project.id));

  // 4. Duplicate the newly created project
  const duplicated = await f.request("/api/projects/duplicate", {
    projectId: created.body.project.id,
    title: "Vertical Social Reel (Copy)",
  });
  assert.equal(duplicated.status, 200);
  assert.equal(duplicated.body.project.title, "Vertical Social Reel (Copy)");
  assert.notEqual(duplicated.body.project.id, created.body.project.id);

  // 5. Switch back to the default project
  const switched = await f.request("/api/projects/switch", {
    projectId: defaultProj.id,
  });
  assert.equal(switched.status, 200);
  assert.equal(switched.body.project.id, defaultProj.id);
  assert.equal(f.server.project().id, defaultProj.id);

  // 6. Download project JSON
  const downloadRes = await fetch(f.server.origin + "/api/projects/download/" + created.body.project.id);
  assert.equal(downloadRes.status, 200);
  const downloadedData = await downloadRes.json();
  assert.equal(downloadedData.id, created.body.project.id);
  assert.equal(downloadedData.canvas.width, 1080);

  // 7. Delete the duplicate project
  const deleted = await f.request("/api/projects/delete", {
    projectId: duplicated.body.project.id,
  });
  assert.equal(deleted.status, 200);

  // Verify it is gone from the list
  const listAfterDelete = await f.request("/api/projects");
  assert.ok(!listAfterDelete.body.projects.some((p) => p.id === duplicated.body.project.id));

  // 8. Import a custom project JSON
  const customProject = {
    schemaVersion: "1.0.0",
    revision: 1,
    title: "Imported Test Sequence",
    canvas: { width: 1280, height: 720, backgroundColor: "#000000" },
    timebase: { fps: { numerator: 24, denominator: 1 }, durationTicks: 480000 },
    tracks: [],
    clips: [],
    assets: [],
  };
  const imported = await f.request("/api/projects/import", customProject);
  assert.equal(imported.status, 201);
  assert.equal(imported.body.project.title, "Imported Test Sequence");
  assert.equal(imported.body.project.canvas.width, 1280);
});
