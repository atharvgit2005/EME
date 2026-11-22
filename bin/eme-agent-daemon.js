#!/usr/bin/env node
/**
 * EME Studio Auto-Planning Agent Daemon
 * Connects to the local EME Studio server, listens for queued user prompts,
 * generates deterministic EME edit proposals, and submits them for human review.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CONNECTION_FILE = path.join(ROOT, '.eme/studio/connection.json');

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  console.log('[Agent Daemon] Starting EME Studio Agent Daemon...');
  
  while (!fs.existsSync(CONNECTION_FILE)) {
    console.log('[Agent Daemon] Waiting for connection.json...');
    await sleep(2000);
  }

  const conn = JSON.parse(fs.readFileSync(CONNECTION_FILE, 'utf8'));
  const baseUrl = conn.url || 'http://127.0.0.1:4720';
  const token = conn.token;
  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${token}`
  };

  console.log(`[Agent Daemon] Connected to Studio at ${baseUrl}`);

  const processedRequests = new Set();

  while (true) {
    try {
      const res = await fetch(`${baseUrl}/api/agent/context`, { headers });
      if (!res.ok) {
        await sleep(1500);
        continue;
      }

      const context = await res.json();
      const queuedRequests = context.requests || [];
      const project = context.project;

      for (const req of queuedRequests) {
        if (processedRequests.has(req.id)) continue;
        console.log(`[Agent Daemon] Processing prompt: "${req.prompt}" (request ${req.id})`);

        const promptLower = (req.prompt || '').toLowerCase().trim();
        let operations = [];
        let summary = '';

        if (promptLower.includes('clear') || promptLower.includes('remove all') || promptLower.includes('delete all')) {
          summary = 'Clear all clips from the timeline as requested.';
          for (const clip of (project.clips || [])) {
            operations.push({
              type: 'delete_clip',
              params: { clipId: clip.id }
            });
          }
        } else if (promptLower.includes('title') || promptLower.includes('text') || promptLower.includes('caption')) {
          // Extract title text if in quotes or after keywords
          const quoteMatch = req.prompt.match(/["']([^"']+)["']/);
          const titleText = quoteMatch ? quoteMatch[1] : req.prompt.replace(/^(add|insert|create)\s+(title|text|caption)\s*/i, '').trim() || 'NEW TITLE';
          const durationSec = 4;
          const durationTicks = durationSec * 120000;
          const startTick = req.playheadTick != null ? req.playheadTick : 0;
          const titleId = `title-${Date.now().toString(36)}`;

          summary = `Add title "${titleText}" for ${durationSec}s at ${startTick / 120000}s.`;
          operations.push({
            type: 'insert_clip',
            params: {
              id: titleId,
              trackId: 'titles',
              type: 'text',
              startTick,
              durationTicks,
              transform: { x: 0, y: 140 },
              typography: {
                text: titleText,
                fontSize: 44,
                color: promptLower.includes('orange') ? '#ff8833' : '#f6f2e8',
                textAlign: 'center'
              }
            }
          });
        } else if (promptLower.includes('split') || promptLower.includes('cut')) {
          const splitTick = req.playheadTick || 240000;
          summary = `Split clips at playhead position (${splitTick / 120000}s).`;
          for (const clip of (project.clips || [])) {
            if (clip.startTick < splitTick && clip.startTick + clip.durationTicks > splitTick) {
              operations.push({
                type: 'split_clip',
                params: {
                  clipId: clip.id,
                  splitTick: splitTick
                }
              });
            }
          }
        } else {
          // General default fallback plan
          summary = `Apply editorial adjustments for: "${req.prompt}".`;
          // If no specific recognized command, reply with clarification
          await fetch(`${baseUrl}/api/agent/reply`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              requestId: req.id,
              message: `Received request: "${req.prompt}". You can specify commands like "clear the timeline", "add title 'MY TITLE'", or "split at playhead".`
            })
          });
          processedRequests.add(req.id);
          continue;
        }

        if (operations.length > 0) {
          const planRes = await fetch(`${baseUrl}/api/agent/plan`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              requestId: req.id,
              baseRevision: project.revision,
              summary,
              operations
            })
          });

          if (planRes.ok) {
            console.log(`[Agent Daemon] Successfully submitted proposal for: "${req.prompt}"`);
            processedRequests.add(req.id);
          } else {
            const errData = await planRes.json().catch(() => ({}));
            console.error(`[Agent Daemon] Failed to submit plan:`, errData);
          }
        }
      }
    } catch (err) {
      console.error('[Agent Daemon] Poll error:', err.message);
    }
    await sleep(1500);
  }
}

main().catch(console.error);
