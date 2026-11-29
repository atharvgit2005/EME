#!/usr/bin/env node
const { StudioServer } = require("../src/studio/server.js");
const { spawn } = require("node:child_process");
const path = require("node:path");
const args = process.argv.slice(2);
if(args.includes('--help')||args.includes('-h')){
 console.log('EME Studio\nUsage: eme-studio [--port 4720] [--export-timeout-minutes 30] [--no-agent]\n       eme-studio --doctor\n\nRuntime: Node >=20.20.1, ffmpeg (colorspace/lut3d) and ffprobe. Image import, native text and sample artwork also require python3 with Pillow (including ImageCms).\nExports run from committed snapshots, show native phases and can be cancelled. The default export deadline is 30 minutes; --export-timeout-minutes accepts 1–240.');process.exit(0);
}
if(args.includes('--doctor')){const report=require('../src/studio/runtime-check').checkRuntime();console.log(JSON.stringify(report,null,2));process.exit(report.coreReady&&report.imageAndTextReady?0:1);}
const timeoutIndex=args.indexOf('--export-timeout-minutes');
const minutes=timeoutIndex>=0?Number(args[timeoutIndex+1]):30;
if(!Number.isFinite(minutes)||minutes<1||minutes>240||!Number.isSafeInteger(minutes*60000))throw Error('Export timeout must be between 1 and 240 minutes.');
const index = args.indexOf("--port");
const port =
  index >= 0 ? Number(args[index + 1]) : Number(process.env.PORT || 4720);
if (!Number.isInteger(port) || port < 0 || port > 65535)
  throw Error("Use a valid port.");
let agentChild = null;
const studio = new StudioServer({ port, renderTimeoutMs:minutes*60000 });
studio
  .start()
  .then(() => {
    console.log("EME Studio is running at " + studio.origin);
    console.log(
      "Connect your local IDE with: node " +
        path.resolve(__dirname, "eme-studio-mcp.js"),
    );
    if (!args.includes("--no-agent")) {
      agentChild = spawn(process.execPath, [path.join(__dirname, "eme-agent-daemon.js")], {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, EME_STUDIO_URL: studio.origin },
      });
      agentChild.stdout.on("data", (d) => process.stdout.write(d));
      agentChild.stderr.on("data", (d) => process.stderr.write(d));
    }
  })
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    if (agentChild) try { agentChild.kill("SIGTERM"); } catch {}
    studio.close().then(() => process.exit(0));
  });
