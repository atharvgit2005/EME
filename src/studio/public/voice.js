"use strict";
(() => {
  const el = id => document.getElementById(id);
  const host = window.emeVoiceHost;
  const prompt = el("prompt");
  let configured = false, phase = "idle", draft = null, session = null;
  const busy = () => ["permission", "listening", "transcribing"].includes(phase);
  const defaultMessage = () => configured
    ? "Wispr · Record up to 60s. Audio is sent to Wispr when you stop."
    : "Wispr API not configured · Use desktop dictation or try demo.";

  function contextLabel() {
    const context = draft || host.snapshot();
    const stale = draft && draft.baseRevision !== host.snapshot().baseRevision;
    const label = draft?.label || host.selectionLabel();
    el("voice-context").textContent = `${label} · ${(context.playheadTick / 120000).toFixed(1)}s${stale ? " · Timeline changed" : ""}`;
    el("voice-rebind").hidden = !draft || busy();
  }
  function show(next, message) {
    phase = next;
    el("voice-status").textContent = message;
    el("voice-status").dataset.phase = phase;
    el("dictate").textContent = phase === "listening" ? "■ Stop" : "◉ Dictate";
    el("dictate").setAttribute("aria-pressed", String(phase === "listening"));
    el("dictate").disabled = ["permission", "transcribing"].includes(phase);
    el("voice-cancel").hidden = !busy();
    el("voice-demo").disabled = busy();
    prompt.readOnly = busy();
    host.buttons();
    contextLabel();
  }
  function capture(inputSource) {
    // An existing draft keeps its original target until explicitly rebound.
    draft ||= { ...host.snapshot(), label: host.selectionLabel() };
    draft.inputSource = inputSource;
  }
  function release(s) {
    clearTimeout(s.timer);
    s.stream?.getTracks().forEach(track => track.stop());
  }
  function cancel() {
    const s = session;
    session = null;
    if (s) {
      s.controller.abort();
      if (s.recorder?.state === "recording") s.recorder.stop();
      release(s);
      draft = s.previousDraft;
    }
    show("idle", "Recording cancelled. Your draft is preserved.");
  }

  async function wavBase64(blob) {
    const audio = new AudioContext();
    let decoded;
    try { decoded = await audio.decodeAudioData(await blob.arrayBuffer()); }
    finally { await audio.close(); }
    const count = Math.min(60 * 16000, Math.floor(decoded.duration * 16000));
    if (count < 1600) throw Error("Recording was too short. Speak for at least a moment.");
    const offline = new OfflineAudioContext(1, count, 16000);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const samples = (await offline.startRendering()).getChannelData(0);
    const bytes = new Uint8Array(44 + samples.length * 2);
    const view = new DataView(bytes.buffer);
    const tag = (at, value) => [...value].forEach((c, i) => { bytes[at + i] = c.charCodeAt(0); });
    tag(0, "RIFF"); view.setUint32(4, bytes.length - 8, true); tag(8, "WAVEfmt ");
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, 16000, true); view.setUint32(28, 32000, true);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    tag(36, "data"); view.setUint32(40, bytes.length - 44, true);
    samples.forEach((sample, i) => {
      const value = Math.max(-1, Math.min(1, sample));
      view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
    });
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192)
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  }

  async function transcribe(s) {
    release(s);
    if (session !== s) return;
    show("transcribing", "Transcribing with Wispr…");
    try {
      const audio = await wavBase64(new Blob(s.chunks, { type: s.recorder.mimeType }));
      s.chunks = [];
      if (session !== s) return;
      const response = await fetch("/api/voice/transcribe", {
        method: "POST", signal: s.controller.signal,
        headers: { "Content-Type": "application/json", "X-EME-Review": document.querySelector('meta[name="eme-review"]').content },
        body: JSON.stringify({ audio }),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error || "Transcription failed. Try again or type your request.");
      if (session !== s) return;
      const text = [s.before.trim(), data.text].filter(Boolean).join("\n");
      if (text.length > 4000) throw Error("Combined draft exceeds 4000 characters. Shorten it and record again.");
      prompt.value = text;
      session = null;
      show("ready", "Transcript ready · Review the text, then Send.");
      prompt.focus();
    } catch (err) {
      if (session !== s) return;
      session = null;
      draft = s.previousDraft;
      show("error", err.message);
    }
  }
  async function start() {
    if (!configured) {
      show("idle", defaultMessage());
      prompt.focus();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.AudioContext || !window.OfflineAudioContext) {
      show("error", "Recording is unavailable in this browser. Use desktop dictation or type your request.");
      return;
    }
    host.pause();
    const s = { controller: new AbortController(), chunks: [], bytes: 0, before: prompt.value,
      previousDraft: draft ? { ...draft } : null };
    session = s;
    capture("wispr");
    show("permission", "Allow microphone access to record your request…");
    try {
      s.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true }, video: false });
      if (session !== s) { release(s); return; }
      s.recorder = new MediaRecorder(s.stream);
      s.recorder.ondataavailable = event => {
        if (session !== s || !event.data.size) return;
        s.bytes += event.data.size;
        if (s.bytes > 5 * 1024 * 1024) {
          cancel();
          show("error", "Recording exceeded the size limit. Try a shorter request.");
          return;
        }
        s.chunks.push(event.data);
      };
      s.recorder.onstop = () => transcribe(s);
      s.recorder.onerror = () => { if (session === s) { cancel(); show("error", "Microphone recording failed. Try again or type your request."); } };
      s.recorder.start(250);
      s.timer = setTimeout(() => { if (session === s && s.recorder.state === "recording") s.recorder.stop(); }, 60000);
      show("listening", "Listening… Stop when finished, or Cancel to discard.");
    } catch (err) {
      release(s);
      if (session !== s) return;
      session = null;
      draft = s.previousDraft;
      show("error", err.name === "NotAllowedError"
        ? "Microphone access denied. Allow it in your browser, or type your request."
        : "Could not start the microphone. Check your device or type your request.");
    }
  }
  el("dictate").onclick = () => {
    if (phase === "listening") {
      show("transcribing", "Finishing recording…");
      session.recorder.stop();
    } else if (!busy()) start();
  };
  el("voice-cancel").onclick = cancel;
  el("voice-demo").onclick = () => {
    const example = host.demoPrompt(draft ? draft.selection : host.snapshot().selection);
    if ((prompt.value + "\n" + example).length > 4000) {
      show("error", "Shorten your draft before adding an example."); return;
    }
    capture("voice-demo");
    prompt.value = [prompt.value.trim(), example].filter(Boolean).join("\n");
    show("ready", "Demo example · No recording or Wispr API call. Review, then Send.");
    prompt.focus();
  };
  el("voice-rebind").onclick = () => {
    draft = { ...host.snapshot(), label: host.selectionLabel(), inputSource: draft?.inputSource || "typed" };
    show("ready", "Context updated · Check the text still refers to the right clip, then Send.");
  };
  prompt.addEventListener("input", () => { if (!prompt.value.trim() && !busy()) window.emeVoice.reset(); });
  window.addEventListener("pagehide", () => { if (session) cancel(); });
  window.emeVoice = {
    isBusy: busy,
    update: contextLabel,
    context: () => {
      const { label, ...context } = draft || { ...host.snapshot(), inputSource: "typed" };
      return context;
    },
    reset: () => { draft = null; show("idle", defaultMessage()); },
  };
  fetch("/api/voice/status").then(r => { if (!r.ok) throw Error(); return r.json(); }).then(status => {
    configured = status.configured;
    if (phase === "idle") show("idle", defaultMessage());
  }).catch(() => { if (phase === "idle") show("error", "Voice status unavailable. You can still type your request."); });
})();
