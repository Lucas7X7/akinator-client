# akinator-client — Render smoke test

Minimal web service that proves `akinator-client` works from a hosted
(datacenter) IP — including `continue()` over the direct transport,
with no proxy or ScraperAPI key.

> The dependency uses the `npm:akinator-client@1.4.0` alias spec on
> purpose: inside this monorepo, plain `^1.4.0` makes npm link the
> parent package (`file:..`) instead of installing the published
> registry version this smoke test is meant to exercise.

## Deploy on Render

**Blueprint (one click from the repo root):** in the Render dashboard choose
**New → Blueprint**, connect this repository, and confirm. The root
[`render.yaml`](../render.yaml) creates the service automatically
(root directory `render-smoke/`, build `npm install`, start `npm start`,
health check on `/`).

**Manual alternative:**

1. **New → Web Service**, connect this repository.
2. **Root Directory:** `render-smoke`
3. **Build Command:** `npm install`
4. **Start Command:** `npm start`
5. Deploy.

The free instance spins down when idle — the first request after deploy
can take up to a minute to wake up.

## Endpoints

- `GET /` — health check: `{"ok": true, ...}`
- `GET /smoke` — plays a full game from the server's egress IP
  (answers Yes to everything), then calls `continue()` after the
  proposal and reports the result as JSON, for example:

```json
{
  "ok": true,
  "firstQuestion": "Is your character a singer?",
  "answersGiven": 6,
  "proposal": "A player who always approves",
  "ko": false,
  "durationMs": 8123,
  "stage": "continue",
  "afterContinue": { "step": 10, "question": "Is your character a female?" }
}
```

If `/exclude` is challenged from Render's network, instead you get:

```json
{ "ok": false, "stage": "error", "code": "ANTI_BOT_CHALLENGE", "retryable": false, "message": "..." }
```

## Run locally

```bash
npm install
npm start        # PORT env var, default 3000
# then open http://localhost:3000/smoke
```
