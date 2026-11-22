# Wispr Flow and viaSocket submission integration

## Submission status

The Studio voice UI, Wispr REST adapter and viaSocket outgoing webhook adapter
are implemented. Automated tests use synthetic audio and mocked partner responses.
Live viaSocket verification passed on 31 October 2026: the published **EME Events —
Live Integration** workflow received an `integration.test` event from the running
Studio server and its **Validate EME event** step returned `accepted: true` and
`status: "recorded"`, with the matching event ID and project revision. Local evidence
is under `.artifacts/partner-integrations/viasocket-live.json` and
`viasocket-live.png`. The webhook URL is stored only in ignored `.env.local`.

Wispr remains unconfigured and has no live transcription verification.

**Try demo** inserts explicitly labeled example text without using the microphone
or calling Wispr. Sending it uses the real EME request queue with
`inputSource: "voice-demo"`. It still needs the IDE agent to prepare an edit.

## Connect the services

Copy the variables from `config/partners.env.example` into the ignored
`.env.local`, then start Studio:

```sh
node --env-file=.env.local bin/eme-studio.js
```

`WISPR_API_KEY` enables the voice recorder. `VIASOCKET_WEBHOOK_URL` enables outgoing
workflow events. Both values stay on the server. The public status endpoint returns
configuration state and counters, never a key or webhook URL. Configuration is read
at startup; restart Studio after changing it. Neither variable is required for
local editing or the labeled voice demo.

## Wispr flow

1. Open **IDE assistant**, select the relevant clip, and position the playhead.
2. Click **Dictate** and allow microphone access. Playback pauses.
3. Speak for up to 60 seconds, then click **Stop**. **Cancel** discards the recording.
4. Read and correct the transcript in the existing request field, then click **Send**.
5. The connected IDE agent prepares a proposal. Review and apply it in Studio.

The request keeps the selection, playhead tick and project revision captured when
recording started. Changing selection afterward does not silently retarget it.
If the timeline changes, sending fails with a stale-context message. Review the
text and click **Use current context** to explicitly retarget it. Clearing the
draft clears its captured context. Transcription never approves or executes edits.

The browser records through MediaRecorder and converts the recording to 16 kHz
mono, 16-bit PCM WAV. Studio validates the audio, calls Wispr's documented REST
endpoint with a server-held key, and returns only the transcript and provenance.
Language autodetection is left enabled. Hindi/Hinglish accuracy needs live testing.
Only the recorded audio and a small static editing dictionary go to Wispr; project
files, clip names and existing prompt text are not sent. Audio is held in memory
for the request and is not saved by EME. Wispr's retention is governed by the user's
service configuration and agreement.

The transport has a 30-second timeout, bounded responses and no automatic retries
of transcription calls. There is one active transcription per Studio process.
Cancellation aborts the request and ignores late results; it cannot retract audio
already delivered to the provider. Streaming partial transcripts are a later step.
The desktop Flow shortcut remains usable in the regular text field.

API contract sources:
- [Wispr REST API](https://api-docs.wisprflow.ai/rest_api_transcribe)
- [Wispr REST quickstart](https://api-docs.wisprflow.ai/rest_api_quickstart)
- [Wispr context schema](https://api-docs.wisprflow.ai/request_schema)

## viaSocket workflow integration

This slice uses viaSocket's documented **Webhook trigger**. It is an outgoing event
connection for the current local Studio, not an embedded OAuth app catalog or an
API gateway for Wispr. The shared `ApiClient` handles bounded HTTP calls and basic
metrics; the partner adapters own their respective contracts.

1. Create a viaSocket Workflow and choose **When a webhook is triggered**.
2. Put the generated HTTPS URL in `VIASOCKET_WEBHOOK_URL` and restart Studio.
3. Open **Connect IDE** and click **Send test event to viaSocket** to provide sample
   data. This makes a real outgoing request when configured.
4. Map `event`, `eventId`, `project.revision` and the relevant `data` fields into
   the workflow you want, then publish it in viaSocket.
5. Apply an edit or export a video and inspect the corresponding workflow run.

| Event | When | Additional fields |
| --- | --- | --- |
| `integration.test` | User clicks the test button | None |
| `request.queued` | An editing request is accepted | `requestId`, `inputSource` |
| `edit.applied` | A validated edit commits, including direct edits and undo/redo | `executionId`, optional `requestId` |
| `export.succeeded` | Verified output is added to Studio | `exportId`, `sha256` |
| `export.failed` | The render worker reports failure | `exportId` |

Each envelope includes `schemaVersion: 1`, `eventId`, `occurredAt`,
`source: "eme-studio"` and `project: { id, revision }`. Payloads omit prompts,
transcripts, media, filesystem paths and error bodies. Local files are not uploaded
and loopback media URLs are not sent as though they were publicly accessible.

Deliveries run in order in a bounded in-memory queue of 32 events with a 10-second
timeout per request. A partner outage never rolls back a completed edit or export.
There is no automatic retry or durable delivery guarantee in this submission:
pending events can be lost when Studio exits. `eventId` supports deduplication in
the receiving flow. A 2xx response means the webhook accepted the event; inspect
viaSocket to confirm downstream actions succeeded. Studio exposes queue depth,
dropped count, request counts and the last delivery result at
`GET /api/integrations/status` and last delivery status in the connection dialog.

Source: [viaSocket Webhook trigger setup](https://viasocket.com/help/workflow/trigger/webhook-as-trigger).

## Validation

```sh
npm run test:partners
npm run test:studio
npm run test:editor
node scripts/verify-partner-browser.cjs
```

The browser check uses locally installed Playwright/Chrome, a synthetic microphone
and a mock upstream; it does not require or contact either partner account. Set
`EME_PLAYWRIGHT_ROOT` and `EME_CHROME_PATH` if those dependencies live elsewhere.
Screenshots and a JSON report are written under `.artifacts/partner-integrations/`.

Remaining live acceptance: a real spoken request with the user's Wispr key.
The viaSocket run already verifies webhook receipt plus event validation in the
published flow. It records event results in viaSocket run history; no Google Sheets,
Slack, email or other downstream account action has been configured.
