#!/usr/bin/env node
// Isolated browser acceptance: synthetic microphone + mocked partner transports.
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const assert = require("node:assert/strict");
const { chromium } = require(require.resolve("playwright-core", {
  paths: [process.env.EME_PLAYWRIGHT_ROOT || path.join(os.homedir(), "REA/node_modules")],
}));
const { StudioServer } = require("../src/studio/server.js");
const { ApiClient } = require("../src/integrations/api-client.js");
const { WisprAdapter, validateAudio } = require("../src/integrations/wispr/adapter.js");
const { ViaSocketAdapter } = require("../src/integrations/viasocket/adapter.js");

const evidence = path.resolve(__dirname, "../.artifacts/partner-integrations");
const report = { syntheticMicrophone: true, mockedUpstreams: true, checks: [], pageErrors: [] };
let server, browser, root, delayVoice = false, voiceCalls = 0;
async function main() {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "eme-partner-browser-"));
  fs.mkdirSync(evidence, { recursive: true });
  const voice = new WisprAdapter({ env: {}, client: new ApiClient({ fetchImpl: async (_, options) => {
    voiceCalls++;
    validateAudio(JSON.parse(options.body).audio);
    if (delayVoice) await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 5000);
      options.signal.addEventListener("abort", () => { clearTimeout(timer); reject(options.signal.reason); }, { once: true });
    });
    return Response.json({ text: "Make this title smaller." });
  } }) });
  const workflows = new ViaSocketAdapter({ env: { VIASOCKET_WEBHOOK_URL: "https://flow.sokt.io/func/test-only" },
    client: new ApiClient({ fetchImpl: async () => new Response("accepted", { status: 202 }) }) });
  server = await new StudioServer({ root, port: 0, voiceAdapter: voice, workflowAdapter: workflows, tigergraphEnv: {} }).start();
  server.editorCommand({ command: "title", text: "Weekend in Manali", baseRevision: server.project().revision });
  const clipId = server.project().clips[0].id;
  browser = await chromium.launch({
    executablePath: process.env.EME_CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true, args: ["--use-fake-device-for-media-stream"],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, permissions: ["microphone"] });
  const page = await context.newPage();
  page.on("pageerror", error => report.pageErrors.push(error.message));
  page.setDefaultTimeout(10000);
  const waitText = text => page.waitForFunction(text => document.getElementById("voice-status").textContent.includes(text), text);
  const open = async () => {
    await page.goto(server.origin, { waitUntil: "networkidle" });
    await page.locator(`[data-clip="${clipId}"]`).click();
    await page.locator("#tab-agent").click();
  };
  await open();
  await waitText("not configured");
  await page.locator("#dictate").click();
  assert.equal(voiceCalls, 0);
  await page.locator("#voice-demo").click();
  await waitText("Demo example");
  assert.ok((await page.locator("#voice-context").textContent()).includes("Weekend in Manali"));
  await page.screenshot({ path: path.join(evidence, "voice-demo.png") });
  await page.locator("#prompt").fill("Make this title smaller.");
  const requestWait = page.waitForResponse(r => r.url().endsWith("/api/request"));
  await page.locator("#send").click();
  assert.equal((await requestWait).status(), 202);
  assert.equal(server.state.requests.at(-1).inputSource, "voice-demo");
  assert.equal(server.state.requests.at(-1).selection, clipId);
  assert.equal(server.state.proposal, null);
  report.checks.push("Unconfigured mode and labeled demo submit real context without provider calls");

  voice.key = "test-only-mock-key";
  await open();
  await waitText("Record up to");
  await page.locator("#prompt").fill("Keep the wording.");
  await page.locator("#dictate").click();
  await waitText("Listening");
  assert.equal(await page.locator("#send").isDisabled(), true);
  await page.waitForTimeout(400);
  await page.locator("#dictate").click();
  await waitText("Transcript ready");
  assert.equal(await page.locator("#prompt").inputValue(), "Keep the wording.\nMake this title smaller.");
  assert.equal(voiceCalls, 1);
  assert.equal(server.state.requests.length, 1, "Recording never sends a request automatically");
  await page.screenshot({ path: path.join(evidence, "voice-transcript.png") });
  report.checks.push("Synthetic microphone records and converts to valid WAV; transcript appends without auto-send");

  server.editorCommand({ command: "title", text: "Second card", startTick: 600000, baseRevision: server.project().revision });
  const staleWait = page.waitForResponse(r => r.url().endsWith("/api/request"));
  await page.locator("#send").click();
  assert.equal((await staleWait).status(), 409);
  assert.ok((await page.locator("#prompt").inputValue()).includes("Make this title smaller"));
  await page.waitForFunction(() => document.getElementById("voice-context").textContent.includes("Timeline changed"));
  await page.locator("#voice-rebind").click();
  const reboundWait = page.waitForResponse(r => r.url().endsWith("/api/request"));
  await page.locator("#send").click();
  assert.equal((await reboundWait).status(), 202);
  assert.equal(server.state.requests.at(-1).inputSource, "wispr");
  report.checks.push("Stale timeline rejects send, preserves text and allows explicit context rebind");

  await page.locator("#prompt").fill("Preserve this draft.");
  await page.locator("#dictate").click();
  await waitText("Listening");
  await page.locator("#voice-cancel").click();
  await waitText("cancelled");
  await page.waitForTimeout(100);
  assert.equal(await page.locator("#prompt").inputValue(), "Preserve this draft.");
  assert.equal(voiceCalls, 1);
  delayVoice = true;
  await page.locator("#dictate").click();
  await waitText("Listening");
  await page.waitForTimeout(400);
  await page.locator("#dictate").click();
  await page.waitForRequest(r => r.url().endsWith("/api/voice/transcribe"));
  await page.locator("#voice-cancel").click();
  await waitText("cancelled");
  await page.waitForTimeout(200);
  assert.equal(await page.locator("#prompt").inputValue(), "Preserve this draft.");
  assert.equal(voice.inFlight, false);
  report.checks.push("Cancellation releases recording and aborts in-flight transcription without overwriting draft");

  await page.locator("#connect").click();
  await page.locator("#viasocket-test").click();
  await page.waitForFunction(() => document.getElementById("viasocket-status").textContent.includes("Test event accepted"));
  await page.screenshot({ path: path.join(evidence, "partner-connections.png") });
  assert.equal(workflows.status().lastDelivery.event, "integration.test");
  report.checks.push("viaSocket connection UI sends an authenticated test event and reports acceptance");

  const denied = await context.newPage();
  await denied.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("Denied", "NotAllowedError"); };
  });
  await denied.goto(server.origin, { waitUntil: "networkidle" });
  await denied.locator("#tab-agent").click();
  await denied.locator("#prompt").fill("Still editable.");
  await denied.locator("#dictate").click();
  await denied.waitForFunction(() => document.getElementById("voice-status").textContent.includes("access denied"));
  assert.equal(await denied.locator("#prompt").isEditable(), true);
  assert.equal(await denied.locator("#prompt").inputValue(), "Still editable.");
  report.checks.push("Simulated permission denial preserves editable typed input");
  assert.deepEqual(report.pageErrors, []);
}
main().then(() => { report.passed = true; }).catch(error => {
  report.passed = false; report.error = error.stack; process.exitCode = 1;
}).finally(async () => {
  await browser?.close();
  await server?.close();
  if (root) fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(evidence, { recursive: true });
  fs.writeFileSync(path.join(evidence, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
});
