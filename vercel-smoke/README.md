# akinator-client — Vercel smoke test

Serverless smoke test that proves `akinator-client` works from a hosted
(datacenter) IP — including `continue()` over the direct transport,
with no proxy or ScraperAPI key.

> The dependency uses the `npm:akinator-client@1.4.0` alias spec on
> purpose: inside this monorepo, plain `^1.4.0` makes npm link the
> parent package (`file:..`) instead of installing the published
> registry version this smoke test is meant to exercise.

## Deploy on Vercel

1. On vercel.com choose **Add New → Project** and import this repository.
2. **Root Directory:** `vercel-smoke`
3. Leave the build settings at their defaults (Framework Preset: Other;
   `vercel.json` already sets the rewrites and a 60s `maxDuration` for
   the smoke function — a full game takes ~5–10s).
4. Deploy.

## Endpoints

- `GET /` — health check: `{"ok": true, ...}` (also at `/api/health`)
- `GET /smoke` — plays a full game from the function’s egress IP
  (answers Yes to everything), then calls `continue()` after the
  proposal and reports the result as JSON (also at `/api/smoke`):

```json
{
  "ok": true,
  "firstQuestion": "Is your character a female?",
  "answersGiven": 6,
  "proposal": "A player who always approves",
  "ko": false,
  "durationMs": 7654,
  "stage": "continue",
  "afterContinue": { "step": 10, "question": "Does your character wear a cat mask?" }
}
```

If `/exclude` is challenged from Vercel’s network, instead you get:

```json
{ "ok": false, "stage": "error", "code": "ANTI_BOT_CHALLENGE", "retryable": false, "message": "..." }
```

## Run the handlers locally

The handlers are plain Node functions — exercise them directly without
the Vercel CLI:

```bash
npm install
node -e "import('./api/smoke.js').then(async (m) => {
  const res = { writeHead(){}, end(b){ console.log(b); } };
  await m.default({}, res);
})"
```
