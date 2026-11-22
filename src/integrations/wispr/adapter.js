"use strict";

const { ApiClient } = require("../api-client.js");
const ENDPOINT = "https://platform-api.wisprflow.ai/api/v1/dash/api";
const MAX_SECONDS = 60;
function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

// Only the canonical PCM WAV produced by Studio is accepted at this boundary.
function validateAudio(audio) {
  if (typeof audio !== "string" || audio.length > 2560060 ||
      audio.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(audio))
    throw fail("Record up to 60 seconds of audio.");
  const wav = Buffer.from(audio, "base64");
  if (wav.toString("base64") !== audio) throw fail("Invalid audio encoding.");
  if (wav.length < 46 || wav.length > 44 + MAX_SECONDS * 32000 ||
      wav.toString("ascii", 0, 4) !== "RIFF" || wav.readUInt32LE(4) !== wav.length - 8 ||
      wav.toString("ascii", 8, 16) !== "WAVEfmt " || wav.readUInt32LE(16) !== 16 ||
      wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 ||
      wav.readUInt32LE(24) !== 16000 || wav.readUInt32LE(28) !== 32000 ||
      wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16 ||
      wav.toString("ascii", 36, 40) !== "data" || wav.readUInt32LE(40) !== wav.length - 44 ||
      (wav.length - 44) % 2)
    throw fail("Voice input must be 16 kHz mono PCM WAV, up to 60 seconds.");
}

class WisprAdapter {
  constructor({ env = process.env, client = new ApiClient() } = {}) {
    this.key = env.WISPR_API_KEY?.trim() || "";
    this.client = client;
    this.inFlight = false;
  }
  status() {
    return { provider: "wispr", configured: !!this.key,
      mode: this.key ? "configured" : "unconfigured", maxSeconds: MAX_SECONDS,
      transport: "server-rest", apiManagement: "local", metrics: this.client.status() };
  }
  async transcribe({ audio } = {}, { signal } = {}) {
    if (!this.key) throw fail("Wispr API is not configured. Use desktop dictation or try the labeled demo.", 503);
    validateAudio(audio);
    if (this.inFlight) throw fail("Another voice request is being transcribed. Please wait.", 409);
    this.inFlight = true;
    try {
      const data = await this.client.postJson(ENDPOINT, {
        headers: { Authorization: "Bearer " + this.key }, signal,
        body: { audio, context: { app: { name: "EME Studio", type: "ai" },
          dictionary_context: ["EME", "playhead", "lower third", "keyframe", "timeline"] } },
      });
      if (typeof data?.text !== "string" || !data.text.trim())
        throw fail("No speech was returned. Try again or type your request.", 502);
      if (data.text.length > 4000) throw fail("Transcript is too long. Record a shorter request.", 422);
      return { text: data.text.trim(), provider: "wispr", demo: false };
    } finally { this.inFlight = false; }
  }
}

module.exports = { WisprAdapter, validateAudio };
