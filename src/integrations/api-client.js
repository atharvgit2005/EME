"use strict";

// Shared transport boundary for partner adapters. Credentials and payloads never
// enter status/metrics; a future API-management provider can replace this client.
class ApiClient {
  constructor({ fetchImpl = globalThis.fetch, timeoutMs = 30000 } = {}) {
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.metrics = { requests: 0, succeeded: 0, failed: 0, lastDurationMs: null };
  }
  async postJson(url, { headers, body, signal, expectJson = true } = {}) {
    const started = Date.now();
    this.metrics.requests++;
    try {
      const response = await this.fetch(url, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify(body),
        signal: AbortSignal.any([AbortSignal.timeout(this.timeoutMs), ...(signal ? [signal] : [])]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        const err = new Error(response.status === 429
          ? "Partner service rate limit reached. Try again shortly."
          : response.status === 401 || response.status === 403
            ? "Partner service credentials were rejected. Check the server configuration."
            : "Partner service is unavailable. Try again and check the integration status.");
        err.status = response.status === 429 ? 429 : 502;
        throw err;
      }
      if (!expectJson) {
        await response.body?.cancel();
        this.metrics.succeeded++;
        return { accepted: true };
      }
      // Bound provider output without exposing or persisting provider errors.
      const reader = response.body.getReader();
      const parts = [];
      let size = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 65536) throw new Error("Provider response too large");
          parts.push(Buffer.from(value));
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      const data = JSON.parse(Buffer.concat(parts).toString());
      this.metrics.succeeded++;
      return data;
    } catch (cause) {
      this.metrics.failed++;
      if (cause.status) throw cause;
      const err = new Error(signal?.aborted ? "Partner request cancelled."
        : cause.name === "TimeoutError" ? "Partner service timed out. Try again and check the integration status."
          : "Could not reach the partner service or read its response. Try again and check the integration status.");
      err.status = signal?.aborted ? 499 : 502;
      throw err;
    } finally {
      this.metrics.lastDurationMs = Date.now() - started;
    }
  }
  status() { return { ...this.metrics }; }
}

module.exports = { ApiClient };
