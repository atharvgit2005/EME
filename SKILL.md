---
name: eme-studio
description: Autonomous video editing, long-to-short clipping, 9:16 reframing, and word-timed Reels captioning in EME Studio (Desktop-first MCP + Web Editor fallback).
---

# EME Studio Agent Skill

Paste this skill into any IDE or AI agent (Antigravity, Claude Code, Cursor, Codex) to edit, clip, and caption videos in EME Studio.

## 1. Detect Runtime (Desktop App First, Web Fallback Second)
Run `node bin/eme-launch.js --check` (or check `/Applications/EME Studio.app` on macOS):
- **If EME Studio Desktop App IS installed:**
  1. Run `node bin/eme-launch.js` to ensure `eme` MCP (`bin/eme-studio-mcp.js`) is auto-registered in your IDE and open/focus `EME Studio.app`.
  2. Perform **all** inspection, editing, clipping, and captioning through EME MCP / Studio API (`http://127.0.0.1:4720`) so changes appear live in the **Desktop App** (with Pro templates, font packs, VideoToolbox hardware encoding, and local AI planner). Never open a separate browser editor when the Desktop App is installed.
- **If EME Studio Desktop App is NOT installed:**
  1. Run `node bin/eme-launch.js` to start the local EME Studio Web Editor (`http://127.0.0.1:4720`) and open it in the browser.
  2. Commit all edits and captions to the Web Editor timeline (`project.clips`) for manual review.

## 2. Mandatory Edit Workflow (Every Time)
1. **Temporal-First Understanding:** Before making any edit, analyze the video (`POST /api/understand` or MCP `eme_studio_get_scene`) to inspect shots, speech segments, silences, talking-head presence, and highlight clip candidates.
2. **Plan & Commit Everything to Timeline:** Commit every video cut, `9:16` reframe (`set_transform`), audio cleanup (`set_audio_fx` / `skip_silences`), and **every individual caption phrase** (`POST /api/captions/generate` or `insert_clip` with `type: "text"`) into `project.clips` so the user can view, drag, and trim every clip and caption on the EME Editor timeline.
3. **Never Auto-Render:** Stage/commit the full sequence in the EME Editor and stop. Only export (`POST /api/desktop/render` or Export button) when the user explicitly asks to render.
