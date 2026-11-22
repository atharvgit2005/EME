const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ApiClient } = require("../src/integrations/api-client.js");
const { WisprAdapter, validateAudio } = require("../src/integrations/wispr/adapter.js");
const { ViaSocketAdapter } = require("../src/integrations/viasocket/adapter.js");
const { requestContext } = require("../src/studio/request-context.js");
const { StudioServer } = require("../src/studio/server.js");
const { digest } = require("../src/creative/execution-record.js");

function wav(seconds = 0.1) {
  const b = Buffer.alloc(44 + seconds * 32000);
  b.write("RIFF"); b.writeUInt32LE(b.length - 8, 4); b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(b.length - 44, 40);
  return b.toString("base64");
}
test("Wispr sends documented PCM payload with server credentials; no draft or clip data leaves EME", async () => {
  let call;
  const client = new ApiClient({ fetchImpl: async (url, options) => {
    call = { url, ...options };
    return Response.json({ text: "  Lower this clip’s volume.  " });
  } });
  const adapter = new WisprAdapter({ env: { WISPR_API_KEY: "secret-key" }, client });
  const result = await adapter.transcribe({ audio: wav(), prompt: "private", selection: "secret-clip" });
  assert.equal(result.text, "Lower this clip’s volume.");
  assert.equal(result.demo, false);
  assert.equal(call.url, "https://platform-api.wisprflow.ai/api/v1/dash/api");
  assert.equal(call.headers.Authorization, "Bearer secret-key");
  const body = JSON.parse(call.body);
  assert.equal(body.context.app.type, "ai");
  assert.equal(body.language, undefined, "Language autodetection stays enabled");
  assert.ok(!call.body.includes("private") && !call.body.includes("secret-clip"));
  assert.ok(!JSON.stringify(adapter.status()).includes("secret-key"));
  assert.equal(adapter.status().metrics.succeeded, 1);
});
test("Wispr rejects unconfigured, malformed, oversized, empty and overlong transcription", async () => {
  await assert.rejects(new WisprAdapter({ env: {} }).transcribe({ audio: wav() }), { status: 503 });
  assert.doesNotThrow(() => validateAudio(wav(60)));
  for (const audio of ["", "abcd", wav(60.1), wav().slice(0, -1), "A".repeat(2560064)])
    assert.throws(() => validateAudio(audio));
  const wrongRate = Buffer.from(wav(), "base64"); wrongRate.writeUInt32LE(48000, 24);
  assert.throws(() => validateAudio(wrongRate.toString("base64")));
  for (const text of ["", " ", null, "a".repeat(4001)]) {
    const adapter = new WisprAdapter({ env: { WISPR_API_KEY: "test" },
      client: new ApiClient({ fetchImpl: async () => Response.json({ text }) }) });
    await assert.rejects(adapter.transcribe({ audio: wav() }));
    assert.equal(adapter.inFlight, false);
  }
});
test("Transport redacts failures, bounds output, times out and never retries a billed call", async () => {
  for (const response of [new Response("secret-upstream", { status: 401 }),
    new Response("secret-upstream", { status: 429 }), new Response("private-invalid-json"),
    new Response("x".repeat(65537))]) {
    const client = new ApiClient({ fetchImpl: async () => response });
    await assert.rejects(client.postJson("https://example.test", { body: {} }), err => {
      assert.ok(!err.message.includes("secret-upstream") && !err.message.includes("private-invalid-json"));
      return true;
    });
    assert.equal(client.status().requests, 1);
    assert.equal(client.status().failed, 1);
  }
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    const client = new ApiClient({ timeoutMs: 10, fetchImpl: async (_, { signal }) =>
      new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true })) });
    await assert.rejects(client.postJson("https://example.test"), /timed out/);
  } finally { clearTimeout(keepAlive); }
});
test("Wispr serializes calls and propagates cancellation without accepting late text", async () => {
  const controller = new AbortController();
  const adapter = new WisprAdapter({ env: { WISPR_API_KEY: "test" }, client: new ApiClient({
    fetchImpl: async (_, { signal }) => new Promise((resolve, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), { once: true })),
  }) });
  const first = adapter.transcribe({ audio: wav() }, { signal: controller.signal });
  await assert.rejects(adapter.transcribe({ audio: wav() }), { status: 409 });
  controller.abort();
  await assert.rejects(first, /cancelled/);
  assert.equal(adapter.inFlight, false);
});
test("Request context freezes clip, playhead and revision, while retaining typed-request compatibility", () => {
  const project = { revision: 3, clips: [{ id: "clip-a" }], timebase: { durationTicks: 1200000 } };
  const body = { selection: "clip-a", baseRevision: 3, playheadTick: 240000, inputSource: "wispr" };
  assert.deepEqual(requestContext(body, project), { selection: "clip-a", selectedClipIds:["clip-a"], resolvedClipIds:["clip-a"], linkedEditing:true, revision: 3, playheadTick: 240000, inputSource: "wispr" });
  assert.equal(requestContext({}, project).inputSource, "typed");
  for (const override of [{ baseRevision: 2 }, { selection: "deleted" }, { playheadTick: -1 },
    { playheadTick: 1200001 }, { playheadTick: 1.2 }, { inputSource: "unknown" }])
    assert.throws(() => requestContext({ ...body, ...override }, project));
});
test("viaSocket validates destinations and keeps tokens out of status", async () => {
  for (const url of ["http://flow.sokt.io/a", "https://viasocket.com.evil.test/a", "https://localhost/a", "https://user:secret@flow.sokt.io/a"])
    assert.equal(new ViaSocketAdapter({ env: { VIASOCKET_WEBHOOK_URL: url } }).status().configured, false);
  const unconfigured = new ViaSocketAdapter({ env: {} });
  assert.equal((await unconfigured.emit("integration.test", {})).status, "not-configured");
  assert.equal(unconfigured.status().metrics.requests, 0);
});
test("viaSocket sends ordered minimal events and distinguishes accepted webhooks from failed workflows", async () => {
  const calls = [];
  const adapter = new ViaSocketAdapter({ env: { VIASOCKET_WEBHOOK_URL: "https://flow.sokt.io/func/private-token" },
    client: new ApiClient({ fetchImpl: async (url, options) => {
      calls.push(JSON.parse(options.body));
      return new Response("accepted", { status: calls.length === 2 ? 500 : 202 });
    } }) });
  const first = adapter.emit("request.queued", { id: "project", revision: 2 },
    { requestId: "r", prompt: "secret prompt", path: "/private", inputSource: "voice-demo" });
  const second = adapter.emit("edit.applied", { id: "project", revision: 3 }, { executionId: "e" });
  assert.equal((await first).status, "accepted");
  assert.equal((await second).status, "failed");
  assert.deepEqual(calls.map(c => c.event), ["request.queued", "edit.applied"]);
  assert.deepEqual(calls[0].data, { requestId: "r", inputSource: "voice-demo" });
  assert.notEqual(calls[0].eventId, calls[1].eventId);
  assert.equal(adapter.status().pending, 0);
  assert.ok(!JSON.stringify(adapter.status()).includes("private-token"));
  await adapter.close();
});
test("Studio protects voice and workflow POSTs; requests retain context without applying an edit", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "eme-partners-"));
  const deliveries = [];
  const voice = new WisprAdapter({ env: { WISPR_API_KEY: "private-key" },
    client: new ApiClient({ fetchImpl: async () => Response.json({ text: "Make this smaller." }) }) });
  const workflows = new ViaSocketAdapter({ env: { VIASOCKET_WEBHOOK_URL: "https://flow.sokt.io/func/test" },
    client: new ApiClient({ fetchImpl: async (_, options) => { deliveries.push(JSON.parse(options.body)); return new Response(null, { status: 204 }); } }) });
  const server = await new StudioServer({ root, port: 0, voiceAdapter: voice, workflowAdapter: workflows, tigergraphEnv: {} }).start();
  t.after(async () => { await server.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const post = async (route, body, auth = true) => {
    const response = await fetch(server.origin + route, { method: "POST", headers: {
      "Content-Type": "application/json", ...(auth ? { Origin: server.origin, "X-EME-Review": server.csrf } : {}),
    }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  for (const route of ["/api/voice/transcribe", "/api/integrations/viasocket/test"])
    assert.equal((await post(route, {}, false)).status, 403);
  assert.equal((await post("/api/voice/transcribe", { audio: wav() })).body.text, "Make this smaller.");
  assert.equal((await post("/api/editor/command", { command: "title", text: "Sample", baseRevision: server.project().revision })).status, 200);
  const project = server.project(), before = digest(project);
  const body = { prompt: "Make this smaller.", selection: project.clips[0].id,
    baseRevision: project.revision, playheadTick: 120000, inputSource: "wispr" };
  const queued = await post("/api/request", body);
  assert.equal(queued.status, 202);
  assert.equal(queued.body.playheadTick, 120000);
  assert.equal(queued.body.inputSource, "wispr");
  assert.deepEqual(queued.body.selectedClipIds,[project.clips[0].id]);
  const inboxResponse=await fetch(server.origin+"/api/agent/context",{headers:{Authorization:"Bearer "+server.agentToken}});
  assert.equal(inboxResponse.status,200);const inbox=await inboxResponse.json();
  assert.deepEqual(inbox.requests.at(-1).selectedClipIds,queued.body.selectedClipIds);
  assert.deepEqual(inbox.requests.at(-1).resolvedClipIds,queued.body.resolvedClipIds);
  assert.equal(digest(server.project()), before);
  assert.equal((await post("/api/request", { ...body, baseRevision: -1 })).status, 409);
  await workflows.queue;
  assert.ok(deliveries.some(d => d.event === "edit.applied"));
  assert.ok(deliveries.some(d => d.event === "request.queued"));
  assert.ok(!JSON.stringify(deliveries).includes("Make this smaller"));
  const status = await (await fetch(server.origin + "/api/integrations/status")).text();
  assert.ok(!status.includes("private-key") && !status.includes("flow.sokt.io"));
  assert.equal((await fetch(server.origin + "/voice.js")).status, 200);
  server.state.sceneJob = { status: "RUNNING" };
  assert.equal((await post("/api/scene/cancel", {})).status, 202);
  assert.equal((await post("/api/integrations/viasocket/test", {})).body.status, "accepted",
    "Cancelling scene analysis must not shut down workflow delivery");
});

 test("Request context freezes explicit targets and verifies linked dependencies rather than trusting supplied IDs",()=>{
 const project={revision:7,clips:[{id:'v',type:'video',metadata:{linkedAudioClipIds:['a']}},{id:'a',type:'audio'},{id:'caption',type:'text',metadata:{captionSourceClipId:'v'}},{id:'other',type:'text'}],timebase:{durationTicks:1200000}};
 const body={selection:'v',selectedClipIds:['v','other'],resolvedClipIds:['v','a','caption','other'],linkedEditing:true,baseRevision:7,inputSource:'wispr'},context=requestContext(body,project);
 assert.deepEqual(context.selectedClipIds,['v','other']);assert.deepEqual(context.resolvedClipIds,['v','a','caption','other']);body.selectedClipIds.push('a');assert.deepEqual(context.selectedClipIds,['v','other']);
 const valid={...body,selectedClipIds:['v','other']};
 for(const patch of [{baseRevision:6},{baseRevision:undefined},{selectedClipIds:['deleted']},{selectedClipIds:['v','v']},{selectedClipIds:[]},{resolvedClipIds:['v','other']},{resolvedClipIds:['v','a','caption','other','invented']},{linkedEditing:'yes'}])assert.throws(()=>requestContext({...valid,...patch},project));
 assert.deepEqual(requestContext({...valid,linkedEditing:false,resolvedClipIds:['v','caption','other']},project).resolvedClipIds,['v','caption','other']);
 });
