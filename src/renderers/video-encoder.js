/**
 * Hardware Video Encoder & No-Reencode Concat Helper (Phase 13)
 * Uses Apple Silicon VideoToolbox (h264_videotoolbox / hevc_videotoolbox / prores_videotoolbox)
 * on macOS to offload video encoding from the CPU, with libx264/libx265 fallback elsewhere.
 */

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

let _vtCache = null;

function hasVideoToolbox() {
  if (_vtCache !== null) return _vtCache;
  if (process.platform !== "darwin") {
    _vtCache = false;
    return false;
  }
  try {
    const out = execFileSync("ffmpeg", ["-v", "error", "-encoders"], {
      encoding: "utf8",
      timeout: 5000,
    });
    _vtCache = out.includes("h264_videotoolbox");
  } catch {
    _vtCache = false;
  }
  return _vtCache;
}

function getVideoEncoderArgs({ isMov = false, isWebm = false, isHevc = false, bitrate = "8M" } = {}) {
  const useVt = hasVideoToolbox();
  if (isMov) {
    return useVt
      ? ["-c:v", "prores_videotoolbox", "-profile:v", "2", "-c:a", "pcm_s16le"]
      : ["-c:v", "prores_ks", "-profile:v", "2", "-c:a", "pcm_s16le"];
  }
  if (isWebm) {
    return ["-c:v", "libvpx-vp9", "-crf", "24", "-b:v", "0", "-c:a", "libopus"];
  }
  if (isHevc) {
    return useVt
      ? ["-c:v", "hevc_videotoolbox", "-tag:v", "hvc1", "-b:v", "6M", "-allow_sw", "1", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"]
      : ["-c:v", "libx265", "-tag:v", "hvc1", "-preset", "medium", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"];
  }
  return useVt
    ? ["-c:v", "h264_videotoolbox", "-b:v", bitrate, "-allow_sw", "1", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"]
    : ["-c:v", "libx264", "-preset", "fast", "-crf", "18", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"];
}

/**
 * Join pre-encoded or compatible segments without re-encoding (-f concat -safe 0 -c copy).
 */
function concatSegmentsNoReencode({ segments = [], outputPath, tempDir }) {
  if (!segments.length) throw new Error("No segments to concatenate");
  const listPath = path.join(tempDir || path.dirname(outputPath), "concat-list.txt");
  const lines = segments.map((s) => `file '${String(s).replace(/'/g, "'\\''")}'`);
  fs.writeFileSync(listPath, lines.join("\n"), "utf8");
  const res = spawnSync(
    "ffmpeg",
    ["-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", listPath, "-c", "copy", "-movflags", "+faststart", outputPath],
    { encoding: "utf8", timeout: 60000 },
  );
  if (res.status !== 0) {
    throw new Error(`No-reencode concat failed: ${res.stderr || res.status}`);
  }
  return outputPath;
}

module.exports = {
  concatSegmentsNoReencode,
  getVideoEncoderArgs,
  hasVideoToolbox,
};
