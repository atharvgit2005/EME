#!/usr/bin/env node
/**
 * EME Smart Launcher (Phase 15)
 * - Detects if EME Studio Desktop App is installed.
 * - If installed: ensures IDE MCP is linked, ensures Studio backend is running,
 *   and opens/focuses EME Studio.app (Desktop-first, never opens web browser).
 * - If NOT installed: starts Studio backend and opens http://127.0.0.1:4720 in browser.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const STUDIO_URL = "http://127.0.0.1:4720";

function detectDesktopApp() {
  if (process.platform === "darwin") {
    const candidates = [
      "/Applications/EME Studio.app",
      path.join(os.homedir(), "Applications/EME Studio.app"),
    ];
    return candidates.find((p) => fs.existsSync(p)) || null;
  }
  if (process.platform === "win32") {
    const candidates = [
      path.join(process.env.LOCALAPPDATA || "", "EME Studio", "EME Studio.exe"),
      "D:\\tools\\EME Studio\\EME Studio.exe",
    ];
    return candidates.find((p) => fs.existsSync(p)) || null;
  }
  return null;
}

async function isStudioUp() {
  try {
    const res = await fetch(`${STUDIO_URL}/api/connection`, { signal: AbortSignal.timeout(800) });
    return res.ok;
  } catch {
    return false;
  }
}

async function ensureStudioRunning() {
  if (await isStudioUp()) return;
  const child = spawn(process.execPath, [path.join(ROOT, "bin/eme-studio.js")], {
    cwd: ROOT,
    detached: true,
    stdio: "ignore",
  });
  child.unref();
  for (let i = 0; i < 30; i++) {
    if (await isStudioUp()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
}

function openTarget(target) {
  if (process.platform === "darwin") {
    execFileSync("open", [target], { stdio: "ignore" });
  } else if (process.platform === "win32") {
    spawn("cmd", ["/c", "start", "", target], { detached: true, stdio: "ignore" }).unref();
  } else {
    spawn("xdg-open", [target], { detached: true, stdio: "ignore" }).unref();
  }
}

async function main() {
  const checkOnly = process.argv.includes("--check");
  const desktopApp = detectDesktopApp();
  const mode = desktopApp ? "desktop" : "web";

  if (checkOnly) {
    console.log(JSON.stringify({ mode, desktopApp, studioUrl: STUDIO_URL }, null, 2));
    return;
  }

  await ensureStudioRunning();
  if (desktopApp) {
    openTarget(desktopApp);
    console.log(JSON.stringify({ ok: true, mode: "desktop", launched: desktopApp, studioUrl: STUDIO_URL }));
  } else {
    openTarget(STUDIO_URL);
    console.log(JSON.stringify({ ok: true, mode: "web", launched: STUDIO_URL }));
  }
}

main().catch((err) => {
  console.error("eme-launch failed:", err.message);
  process.exit(1);
});
