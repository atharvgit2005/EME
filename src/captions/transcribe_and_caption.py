#!/usr/bin/env python3
"""
Transcribe full video audio with Whisper (transformers) and generate
word-grouped Reels caption clips for all speaking persons.
"""

import json
import subprocess
import sys
import tempfile
from pathlib import Path
import torch
from transformers import pipeline


def extract_wav_16k(video_path: str, wav_path: str) -> None:
    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", video_path, "-ac", "1", "-ar", "16000", "-f", "wav", wav_path],
        check=True,
    )


def group_words_into_captions(chunks: list[dict], max_words: int = 4, max_gap: float = 0.65) -> list[dict]:
    captions = []
    cur_words = []
    cur_start = None
    cur_end = None

    for ch in chunks:
        word = str(ch.get("text", "")).strip()
        ts = ch.get("timestamp") or (None, None)
        if not word or ts[0] is None:
            continue
        w_start = float(ts[0])
        w_end = float(ts[1]) if ts[1] is not None else w_start + 0.35

        if cur_start is None:
            cur_start = w_start
            cur_end = w_end
            cur_words = [word]
            continue

        gap = w_start - cur_end
        if len(cur_words) >= max_words or gap > max_gap or (cur_words[-1].endswith((".", "?", "!")) and len(cur_words) >= 2):
            captions.append({
                "text": " ".join(cur_words),
                "start": round(cur_start, 2),
                "dur": round(max(0.45, cur_end - cur_start), 2),
            })
            cur_start = w_start
            cur_end = w_end
            cur_words = [word]
        else:
            cur_words.append(word)
            cur_end = max(cur_end, w_end)

    if cur_words and cur_start is not None:
        captions.append({
            "text": " ".join(cur_words),
            "start": round(cur_start, 2),
            "dur": round(max(0.5, (cur_end or cur_start + 0.5) - cur_start), 2),
        })
    return captions


def main() -> None:
    video_path = sys.argv[1]
    out_json = sys.argv[2]

    with tempfile.TemporaryDirectory() as td:
        wav_path = str(Path(td) / "audio16k.wav")
        extract_wav_16k(video_path, wav_path)

        device = "mps" if torch.backends.mps.is_available() else "cpu"
        asr = pipeline(
            "automatic-speech-recognition",
            model="openai/whisper-base",
            device=device,
            chunk_length_s=30,
        )
        res = asr(wav_path, return_timestamps="word", generate_kwargs={"language": "en"})
        chunks = res.get("chunks", [])
        captions = group_words_into_captions(chunks, max_words=4, max_gap=0.6)

        Path(out_json).write_text(json.dumps({
            "video": video_path,
            "full_text": res.get("text", "").strip(),
            "word_count": len(chunks),
            "caption_count": len(captions),
            "captions": captions,
        }, indent=2), encoding="utf-8")
        print(f"Transcribed {len(chunks)} words -> {len(captions)} caption clips -> {out_json}")


if __name__ == "__main__":
    main()
