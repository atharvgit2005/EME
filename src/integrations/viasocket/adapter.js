"use strict";
const crypto = require("node:crypto");
const { ApiClient } = require("../api-client.js");
const EVENTS = ["request.queued", "edit.applied", "export.succeeded", "export.failed", "integration.test"];

class ViaSocketAdapter {
  constructor({ env = process.env, client = new ApiClient({ timeoutMs: 10000 }) } = {}) {
    this.client = client;
    this.url = env.VIASOCKET_WEBHOOK_URL?.trim() || "";
    this.configurationError = null;
    if (this.url) {
      try {
        const url = new URL(this.url);
        if (url.protocol !== "https:" || url.username || url.password || url.hash ||
            (url.port && url.port !== "443") ||
            !/(^|\.)(viasocket\.com|sokt\.io)$/.test(url.hostname)) throw Error();
      } catch { this.configurationError = "Use an HTTPS webhook URL copied from viaSocket."; }
    }
    this.pending = 0;
    this.dropped = 0;
    this.lastDelivery = null;
    this.controller = new AbortController();
    this.closed = false;
    this.queue = Promise.resolve();
  }
  status() {
    return { provider: "viasocket", configured: !!this.url && !this.configurationError,
      mode: this.configurationError ? "invalid" : this.url ? "configured" : "unconfigured",
      error: this.configurationError, events: EVENTS, pending: this.pending, dropped: this.dropped,
      lastDelivery: this.lastDelivery, metrics: this.client.status() };
  }
  emit(event, project, data = {}) {
    if (!EVENTS.includes(event)) throw Error("Unsupported workflow event");
    if (!this.status().configured || this.closed) return Promise.resolve({ status: "not-configured" });
    if (this.pending >= 32) { this.dropped++; return Promise.resolve({ status: "queue-full" }); }
    // Explicit allowlist keeps prompts, audio, local paths and credentials local.
    const payload = { schemaVersion: 1, eventId: crypto.randomUUID(), event,
      occurredAt: new Date().toISOString(), source: "eme-studio",
      project: { id: project.id, revision: project.revision }, data: {} };
    for (const key of ["requestId", "inputSource", "executionId", "exportId", "sha256"])
      if (typeof data[key] === "string") payload.data[key] = data[key].slice(0, 200);
    this.pending++;
    const deliver = async () => {
      try {
        if (this.closed) return { status: "cancelled" };
        await this.client.postJson(this.url, { body: payload, expectJson: false,
          signal: this.controller.signal, headers: { "X-EME-Event-ID": payload.eventId } });
        this.lastDelivery = { eventId: payload.eventId, event, status: "accepted", at: new Date().toISOString() };
      } catch {
        // An edit/export has already completed; a workflow outage cannot undo it.
        this.lastDelivery = { eventId: payload.eventId, event, status: "failed", at: new Date().toISOString() };
      } finally { this.pending--; }
      return this.lastDelivery;
    };
    this.queue = this.queue.then(deliver, deliver);
    return this.queue;
  }
  async close() {
    this.closed = true;
    this.controller.abort();
    await this.queue;
  }
}

module.exports = { ViaSocketAdapter, EVENTS };
