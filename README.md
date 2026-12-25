# akinator-client

[![npm version](https://img.shields.io/npm/v/akinator-client.svg)](https://www.npmjs.com/package/akinator-client)
[![npm downloads](https://img.shields.io/npm/dm/akinator-client.svg)](https://www.npmjs.com/package/akinator-client)
[![license](https://img.shields.io/npm/l/akinator-client.svg)](https://github.com/Lucas7X7/akinator-client/blob/main/LICENSE)
[![typescript](https://img.shields.io/badge/typescript-5.5+-blue.svg)](https://www.typescriptlang.org/)

A modern, fully typed Node.js client for the [Akinator](https://akinator.com/) game.

> **Coming next: v1.5.0 (Christmas release, landing Dec 26)** — thank you — we're now at **+2.7k downloads/month** on npm! New in this release: challenged `en`/`ru` web starts now fall back to the mobile API **automatically** (default `transport: "auto"` — no solver needed), and challenges surface as retryable `ANTI_BOT_CHALLENGE` with `retryAfter` instead of a bare 403. Also, **`continue()` works over the default direct transport** (since v1.3.2; a `signature` token is not required and the CommonJS build works for `require()` users). Release notes: [CHANGELOG](https://github.com/Lucas7X7/akinator-client/blob/main/CHANGELOG.md).

## Contents

- [Features](#features)
- [Used By](#used-by)
- [Requirements](#requirements)
- [Quick Start](#quick-start)
- [Full Example](#full-example)
- [How the protocol works](#how-the-protocol-works)
- [API Reference](#api-reference)
- [Languages](#languages)
- [Themes](#themes)
- [continue() and the /exclude endpoint](#continue-and-the-exclude-endpoint)
- [Error handling and challenges](#error-handling-and-challenges)
- [FAQ](#faq)
- [Contributing](#contributing)
- [Roadmap](#roadmap)
- [Credits](#credits)
- [License](#license)

## Features

- 🚀 Fully typed TypeScript API
- 🌍 16 supported languages
- 🎭 3 game themes
- 🔄 Complete game lifecycle (start, answer, back, continue, win)
- ☁️ Handles Akinator's current web protection flow (challenge classification + fallbacks)
- 📱 Two backends — website protocol and Akinator's mobile JSON API — with automatic fallback: the default `transport: "auto"` drops to mobile when a web `start()` is challenged, so `en`/`ru` work over plain HTTP with no solver to run
- 🔁 Automatic retries on safe GETs only (state-changing requests — web POSTs and mobile mutating GETs — are sent exactly once, never retried)
- 🌐 HTTP proxy support
- 👶 Child mode support
- 💾 Session persistence (save/load games)

## Used By

Projects using `akinator-client`:

- **[Akino](https://github.com/adproqwq/Akino)** — A third-party Akinator desktop app (Electron + Vue, Material You design).
- **[akinator-bot](https://github.com/Miura55/akinator-bot)** — A LINE bot that plays Akinator (Node.js, with AWS DynamoDB).
- **[chiru-san-bot](https://github.com/chirusanrestart/chiru-san-bot)** — A Brazilian WhatsApp bot (Baileys) with interactive characters and sticker creation.

Using `akinator-client` in your project? Open a pull request to add it here.

## Requirements

- Node.js >= 18
- Node.js only — there is no browser support yet (see Roadmap). Both ESM (`import`) and CommonJS (`require()`) builds are published.

## Quick Start

```bash
npm install akinator-client
```

Create a new client and start a game:

```js
import { AkinatorClient, Languages, Answers, Themes } from "akinator-client";

const akinator = new AkinatorClient({
  language: Languages.English,
  theme: Themes.Character,
});

// Start the game
const first = await akinator.start();
console.log(first.question); // "Is your character real?"

// Answer questions
const result = await akinator.answer(Answers.Yes);
console.log(result.question);

// Go back if needed (undoes the last answer)
await akinator.back();
const again = await akinator.answer(Answers.Yes);

// When Akinator guesses
if (again.won) {
  console.log(akinator.winResult.name);
  await akinator.submitWin();
}
```

The snippets use ESM with top-level `await` — save them as `.mjs` (or set `"type": "module"`), and run with Node or `npx tsx`. CommonJS works too:

```js
const { AkinatorClient, Languages, Answers, Themes } = require("akinator-client");

async function main() {
  const akinator = new AkinatorClient({ language: Languages.English, theme: Themes.Character });
  const first = await akinator.start();
  console.log(first.question);
}
main();
```

No transport option needed for most bots: the default `transport: "auto"` plays over the website and, if that `start()` is answered with an anti-bot challenge, automatically falls back to Akinator's mobile JSON API for the whole game. After `start()`, `client.activeTransport` tells you which backend was chosen (`"web"` or `"mobile"`). Force one with `transport: "mobile"` or `transport: "web"` if you prefer.

> **Heads-up for `en`/`ru`:** as of Dec 2026 those subdomains are challenged for plain HTTP clients over the *web* transport at `start()` from many networks (the other subdomains pass direct). With the default `"auto"` this is handled for you via the mobile fallback; you should only see `ANTI_BOT_CHALLENGE` from `start()` if the web transport is forced (`transport: "web"`) or the mobile fallback is also unavailable — see [Error handling and challenges](#error-handling-and-challenges) for the other fallbacks (another language, proxy/ScraperAPI, or a `cf_clearance` solver + the `cookies` option).

## Full Example

```js
import { AkinatorClient, Languages, Answers, Themes } from "akinator-client";
import readline from "readline";

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((r) => rl.question(q, r));

const akinator = new AkinatorClient({
  language: Languages.English,
  theme: Themes.Character,
});

console.log("Starting game...");
let result = await akinator.start();

while (!akinator.ko) {
  if (akinator.won) {
    const win = akinator.winResult;
    console.log(`\nAkinator guessed: ${win.name}`);
    console.log(`Description: ${win.description}`);

    const confirm = await ask("\nCorrect? (y/n): ");
    if (confirm.trim().toLowerCase() === "y") {
      await akinator.submitWin();
      console.log("Confirmed!");
      break;
    }

    try {
      result = await akinator.continue();
    } catch {
      console.log("\nCould not continue — starting a new game...\n");
      result = await akinator.start();
    }
    continue;
  }

  console.log(`\n${result.question}\n`);
  console.log("0 - Yes | 1 - No | 2 - Don't know | 3 - Probably yes | 4 - Probably no | b - Back");
  const input = await ask("\nAnswer: ");

  if (input.trim().toLowerCase() === "b") {
    try {
      result = await akinator.back();
    } catch {
      console.log("\nAlready at the first question.\n");
    }
    continue;
  }

  const idx = parseInt(input, 10);
  if (isNaN(idx) || idx < 0 || idx > 4) continue;

  const answers = [Answers.Yes, Answers.No, Answers.IDontKnow, Answers.Probably, Answers.ProbablyNot];
  result = await akinator.answer(answers[idx]);
  console.log(`\n(${result.progression.toFixed(1)}%)`);
}

if (akinator.ko) {
  console.log("Akinator couldn't guess! You won!");
}

rl.close();
```

Run with: `npx tsx example.js`

More examples in [`examples/`](https://github.com/Lucas7X7/akinator-client/tree/main/examples):

- [`discord-bot.js`](https://github.com/Lucas7X7/akinator-client/blob/main/examples/discord-bot.js) — Discord bot with buttons, `back()`, and win confirmation
- [`session-persistence.js`](https://github.com/Lucas7X7/akinator-client/blob/main/examples/session-persistence.js) — interactive save/resume of a game in progress
- [`restore-and-continue.js`](https://github.com/Lucas7X7/akinator-client/blob/main/examples/restore-and-continue.js) — restore a won session and call `continue()`

## How the protocol works

Akinator's web app is a small state machine. The client reproduces the requests the browser's `scratch.js` makes, so it needs to keep some server-side state consistent. Here is the full flow:

1. `GET /` — loads the page. The server answers with `Set-Cookie` (`SERVERID...`, `GPID`). The client keeps a mini cookie jar and forwards these on every request.
2. `POST /game` with `sid` (theme) and `cm` (child mode) — returns the question page as **HTML** containing the hidden `session` field (the game token). A `signature` field may also be present in older pages, but the web client never sends one back and the server does not require it. If a page provides one, the client stores and resends it — but games work without it.
3. `POST /answer` repeatedly — returns **JSON**. Every answer response advances `step` and `progression`, and may rotate `session`. The client persists both from every response (this is what makes `continue()` and the win flow work later).
4. `POST /exclude` only after a win (see [continue() and /exclude](#continue-and-the-exclude-endpoint)) — returns JSON with a new guess or question while excluding the previous answer.

A `WinResult` is returned by the `/answer` that guessed right. Its payload also contains the **next `step`**; if you don't persist it, the follow-up `/exclude` request is sent with a stale position and the server rejects it. The client handles this automatically since v1.3.0.

The anti-bot check bites at `/exclude` (see [continue() and the /exclude endpoint](#continue-and-the-exclude-endpoint)) and, on some language subdomains (`en`/`ru`), already at `start()` — those subdomains are challenged even on `GET /`/`POST /game` from many networks, while the others pass direct. `answer()` and `back()` are normally not affected mid-game.

The mobile transport speaks to the game servers the Akinator app uses instead of the website:

1. `GET https://global3.akinator.com/ws/instances_v2.php?...` — an XML directory mapping each (language, subject) pair to its WS base URLs. The client caches it for an hour and picks a candidate server.
2. `GET /new_session` with app-style params (`partner=410`, `player=Android-Phone`, a random `uid`) — returns JSON with an `identification` block (`channel`, `session`, `signature`) and the first question. That triple is the mobile equivalent of the web session state.
3. `GET /answer` / `GET /cancel_answer` with those state params — JSON question responses, like the web equivalents. When `progression` crosses 80, the client also probes `GET /list` to fetch the current guess candidates (the mobile protocol has no proposition field on answer responses).
4. `GET /choice` confirms a guess (`submitWin()`); `GET /exclusion` followed by `GET /answer` with `step=-1&answer=-1` rejects one and continues (`continue()`).

Mobile sessions are pinned to the server that created them — they do not migrate between WS servers — and the backend is chosen at `start()` and locked for the game; saved sessions restore onto the same backend. The mood image (`akitude`) is derived from the per-answer scores each mobile response carries. Credit: the mobile protocol flow here follows the Akinator app API as implemented by the [`akipy`](https://github.com/advnpzn/akipy) Python client (MIT) — thanks, advnpzn.

## API Reference

```ts
import {
  AkinatorClient,
  Languages,
  Themes,
  Answers,
} from "akinator-client";
```

### Constructor

```ts
new AkinatorClient(options?)
```

You can use the enum or the string code directly:

```js
// Using enum
new AkinatorClient({ language: Languages.English })

// Using string code
new AkinatorClient({ language: "en" })
```

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `language` | `Languages \| LanguageCode` | `Languages.Portuguese` | Game language (enum member or string code like `"en"`) |
| `theme` | `Themes` | `Themes.Character` | Game theme |
| `childMode` | `boolean` | `false` | Enable child mode (no explicit content) |
| `proxy` | `string` | - | HTTP proxy URL (e.g. `http://proxy:8080`) |
| `retries` | `number` | `3` | Number of retries for safe (read-only) GET requests only — the initial web page load and mobile reads. State-changing requests are never retried: web POSTs (`/game`, `/answer`, `/cancel_answer`, `/exclude`, `/choice`) and mobile mutating GETs (`answer`, `cancel_answer`, `choice`, `exclusion`) are sent exactly once |
| `timeout` | `number` | `60000` | Per-request timeout in milliseconds |
| `rejectUnauthorized` | `boolean` | `true` direct, `false` with `proxy` | Verify TLS certificates. Fingerprint proxies terminate TLS with their own cert, so verification is off by default when a proxy is set; force it with `rejectUnauthorized: true` |
| `ua` | `string` | Chrome 131 UA | Override the `User-Agent` header |
| `cookies` | `Record<string, string>` | - | Initial cookie jar entries (e.g. a browser-harvested `cf_clearance`; set `ua` to that browser's exact UA and replay from the same egress IP) |
| `beforeRequest` | `(info: { method, url }) => Promise<void> \| void` | - | Awaited before every transport request (including `GET /`). Use it for rate limiting/backoff shared across clients — one limiter closing over many clients serves them all, no private-API patching needed |
| `cfSolverUrl` | `string` | - | Base URL of a [cf-clearance solver service](https://github.com/Lucas7X7/akinator-cf-solver) (e.g. `http://127.0.0.1:3010`). When a request is challenged, the client asks it to solve, applies the returned User-Agent + cookies, and retries once. The solver must share your egress IP (or `proxy`) |
| `transport` | `"web" \| "mobile" \| "auto"` | `"auto"` | Backend selection. `"web"` = the website protocol; `"mobile"` = Akinator's mobile JSON API (the app's WS servers, not behind the web challenge); `"auto"` = web first, mobile fallback when the web `start()` is challenged. The backend used is exposed as `client.activeTransport` and persisted in saved sessions |
| `scraperApiKey` | `string` | - | [ScraperAPI](https://www.scraperapi.com/) key. Optional fallback: routes requests through their sync API if `/exclude` is challenged from your network (see [transport options](#continue-and-the-exclude-endpoint)) |
| `scraperApiSession` | `number` | random | Sticky IP session number used with `scraperApiKey` |

### Methods

| Method | Returns | Throws | Description |
|--------|---------|--------|-------------|
| `start()` | `Promise<AnswerResult>` | Theme not available, HTTP error, anti-bot challenge | Start a new game |
| `answer(answer)` | `Promise<AnswerResult>` | Game not started, already guessed | Answer the current question |
| `back()` | `Promise<AnswerResult>` | Game not started, first question | Go back to the previous question |
| `continue()` | `Promise<AnswerResult>` | Game not started, no guess | Continue after a wrong guess |
| `submitWin()` | `Promise<void>` | Game not started, no guess | Confirm a correct guess |
| `toJSON()` | `SessionData` | — | Serialize the full game state for later restoration |
| `AkinatorClient.fromJSON(data, options?)` | `AkinatorClient` | Invalid session data | Restore a serialized game; explicit `options` override stored transport settings |
| `serialize()` / `AkinatorClient.deserialize(str, options?)` | `string` / `AkinatorClient` | Invalid session data | String form of `toJSON()`/`fromJSON()` |

> **Note on `continue()`:** works over the direct transport by default; if your network is challenged it throws a descriptive error and preserves the win state. See [continue() and the /exclude endpoint](#continue-and-the-exclude-endpoint).

`back()` uses a serialized local history stack to prevent going past the first question. The server-provided `step` is preserved exactly; it is not decremented locally. `continue()` only changes local state after a valid `/exclude` response has been parsed, so a failed request leaves the previous guess intact.

### Properties

| Property | Type | Description |
|----------|------|-------------|
| `question` | `string` | Current question |
| `step` | `number` | Current server step value (opaque; the API may increase it after `back()`) |
| `progression` | `number` | Progress (0-100) |
| `won` | `boolean` | Whether Akinator has presented a guess to confirm or reject (see `winResult`) — not yet confirmed correct |
| `ko` | `boolean` | Whether Akinator gave up |
| `started` | `boolean` | Whether the game has started |
| `winResult` | `WinResult \| undefined` | Character data (`undefined` until `won` is `true`) |
| `answers` | `string[]` | Localized answer labels for the game language |
| `language` | `Languages` | Game region/language |
| `theme` | `Themes` | Game theme |
| `childMode` | `boolean` | Whether child mode is enabled |
| `activeTransport` | `"web" \| "mobile" \| undefined` | Backend of the current game (`undefined` before the first successful `start()`); persisted in saved sessions |

### Types

```ts
type AnswerResult = QuestionAnswerResult | WinAnswerResult | KoAnswerResult;

interface QuestionAnswerResult {
  won: false;
  ko: false;
  akitude: string; // Akinator's current reaction/expression
  step: number;
  progression: number;
  question: string;
  answers: string[];
}

interface WinAnswerResult {
  won: true;
  ko: false;
  akitude: string;
  step: number;
  progression: number;
  question: string;
  answers: string[];
  guess: WinResult;
}

interface KoAnswerResult {
  won: false;
  ko: true;
  akitude: string;
  step: number;
  progression: number;
  question: string;
  answers: string[];
}

interface WinResult {
  propositionId: number;
  basePropositionId: number;
  submittedBy: string;
  name: string;
  pictureUrl: string;
  description: string;
}
```

Also exported: `AkinatorOptions` (the constructor options in the table above), `AkinatorTransport` (the `transport` option: `"web" | "mobile" | "auto"`), `BeforeRequestHook` / `BeforeRequestInfo` (the `beforeRequest` option), `AkinatorErrorCode`, `AnswerResultBase`, and `SessionData` (the `toJSON()` shape restored by `fromJSON()` — treat serialized sessions as secrets). Import any of them as types:

```ts
import type { AkinatorOptions, SessionData } from "akinator-client";
```

## Languages

| Code | Language | Available Themes |
|------|----------|------------------|
| `ar` | العربية | Character |
| `cn` | 中文 | Character |
| `de` | Deutsch | Character, Animals |
| `en` | English | Character, Animals, Objects |
| `es` | Español | Character, Animals |
| `fr` | Français | Character, Animals, Objects |
| `id` | Bahasa Indonesia | Character |
| `il` | עברית | Character |
| `it` | Italiano | Character, Animals |
| `jp` | 日本語 | Character, Animals |
| `kr` | 한국어 | Character |
| `nl` | Nederlands | Character |
| `pl` | Polski | Character |
| `pt` | Português | Character |
| `ru` | Русский | Character |
| `tr` | Türkçe | Character |

## Themes

| Theme | ID | Description |
|-------|-----|-------------|
| `Themes.Character` | 1 | Guess a character (default) |
| `Themes.Objects` | 2 | Guess an object |
| `Themes.Animals` | 14 | Guess an animal |

## continue() and the /exclude endpoint

`continue()` is called after Akinator guessed a character that is **wrong** (`won === true`). It posts to `/exclude`, which re-runs the algorithm excluding that answer and returns either another guess or a fresh question.

```js
if (akinator.won) {
  const next = await akinator.continue();
  console.log(next.won, next.question); // false, "Is your character a woman?"
}
```

It can fail for three independent reasons:

1. **Stale `step`.** The win response carries the *next* `step`; the client persists it and sends it on `/exclude`, mirroring the web client's `continuePartie()` body (`step`, `sid`, `cm`, `progression`, `session`, `forward_answer=1` — no `signature` required).

2. **`forward_answer`.** The browser always sends `forward_answer: 1` on `/exclude`. The library sends it too (v1.3.0). Sending `/exclude` without it is treated as a different (unsupported) call shape.
3. **Anti-bot challenge.** `/exclude` is the endpoint that checks the client before answering; on `en`/`ru` the same check already fires at `start()`. Depending on your IP/network reputation and language subdomain, the server may answer with an HTML page ("Vital API blocked") instead of JSON, and `continue()` throws a descriptive error. The default direct transport passes in normal conditions; datacenter and VPN exits are challenged more often. When it happens, the previous win state is preserved, so you can retry `continue()` — for example after restoring the session through a proxy or ScraperAPI transport.

### Transport options

If `/exclude` is challenged from your network — or `start()` on `en`/`ru`, which are currently challenged for plain HTTP clients from most networks — route through a fallback transport. Note the backend is chosen at `start()` and locked for that game: you cannot switch transports mid-game (a saved session also restores onto its original backend). To change backend, call `start()` again — with `"auto"` it re-negotiates then — or use a new client:

| Transport | Enables `continue()` | Behavior |
|-----------|---------------------|----------|
| Mobile API transport (`transport: "mobile"`, or `"auto"` fallback) | ✅ `en`/`ru` | Plays the whole game over Akinator's mobile JSON API (the app's WS servers) instead of the website, where the managed challenge lives. With the default `"auto"`, a challenged web `start()` falls back to mobile automatically, before any solver is consulted; the backend is chosen at `start()` and locked for the game (`client.activeTransport`). |
| External cf-clearance solver ([akinator-cf-solver](https://github.com/Lucas7X7/akinator-cf-solver)) | ✅ `en`/`ru` | A small local/remote service solves the managed challenge in a headless antidetect browser and returns `cf_clearance` + User-Agent + cookies; set `cfSolverUrl` and the client applies them and retries once (same egress IP the solver used). |
| Default (no options) | ✅ usually | `got-scraping` talks directly to `akinator.com`; whether `/exclude` is challenged depends on your IP's reputation — see item 3 above. |
| `proxy` (plain HTTP proxy) | depends on the exit node | TCP is routed through the proxy; the TLS handshake happens on the exit side. A generic/datacenter proxy may still get challenged. |
| `proxy` pointing at a [ScraperAPI](https://www.scraperapi.com/) sticky session | ✅ | `http://scraperapi.session_number=123456:KEY@proxy-server.scraperapi.com:8001` — the exit side presents a consistent browser profile and IP, so `/exclude` passes. |
| `scraperApiKey` (sync API) | ✅ | Every request is a `GET`/`POST` to `api.scraperapi.com?api_key=...&url=<target>&session_number=N`, and cookies are forwarded with `keep_headers`. Same effect as above without a proxy layer. |

```js
// Option A – ScraperAPI sync API (simplest)
new AkinatorClient({ scraperApiKey: "YOUR_SCRAPERAPI_KEY" })

// Option B – ScraperAPI proxy with a sticky IP session
new AkinatorClient({
  proxy: "http://scraperapi.session_number=123456:YOUR_SCRAPERAPI_KEY@proxy-server.scraperapi.com:8001",
})
```

Notes that matter in practice:

- Each request through ScraperAPI costs **1 credit** (verified via the `urlcost` endpoint); a full game plus a `continue()` uses roughly 15-25 credits.
- The sync API (**Option A**) does **not** forward a custom `User-Agent`: ScraperAPI returns HTTP 500 when `keep_headers` is combined with a custom UA header, so the client only forwards cookies through that path.
- Keep the `session_number` sticky across the whole game (the client does this automatically; it picks a random one unless you pass `scraperApiSession`).
- If you cannot or do not want to use a fallback transport, a failed `continue()` preserves the win state, so you can simply retry later — or recover by starting a fresh game with `start()` (see [Error handling and challenges](#error-handling-and-challenges)).

## Error handling and challenges

The client throws `Error`s with actionable messages. A few realistic patterns:

All errors are `AkinatorError` (extends `Error`) with a machine-readable `code` — `ANTI_BOT_CHALLENGE`, `HTML_RESPONSE`, `HTTP_ERROR` (with `statusCode`), `INVALID_STATE`, `INVALID_OPTIONS`, `INVALID_RESPONSE`, `INVALID_SESSION`, `NETWORK_ERROR` — plus a `retryable` flag and, when the server sends a `Retry-After` header, a `retryAfter` in seconds to back off by, so bots can branch without parsing message text:

```js
import { AkinatorError } from "akinator-client";

await akinator.start();
try {
  await akinator.answer(Answers.Yes);
} catch (err) {
  if (err instanceof AkinatorError && err.code === "ANTI_BOT_CHALLENGE") {
    // retryable: true — the blocked request never reached Akinator,
    // so retrying the same call cannot duplicate it. Retry as-is, or
    // restore the (preserved) win through a fallback transport.
  }
}
```

**One operation at a time.** Calls on the same client are mutually exclusive, not queued: a second concurrent call (e.g. a double-click) rejects immediately with `INVALID_STATE` instead of corrupting the game state. Use one client per game/user.

**Anti-bot challenge (most important).** Any endpoint can throw it when the server answers with a challenge page instead of the game response — `continue()` on `/exclude`, and `start()` on `en`/`ru`:

```js
const aki = new AkinatorClient();

await aki.start();
while (!aki.won && !aki.ko) {
  await aki.answer(Answers.Yes);
}

try {
  await aki.continue();
} catch (err) {
  console.log(err.message);
  // "Akinator served an anti-bot challenge ("Vital API blocked"/Cloudflare) on
  //  "/exclude" instead of JSON. Whether this triggers depends on your
  //  IP/network reputation ... the default direct transport normally passes.
  //  If it keeps happening, retry from a new session, or route through a
  //  proxy / pass a ScraperAPI key ..."  (and the win state is preserved)

  // Recover: retry continue() (optionally restored through a fallback
  // transport), or start over and don't attempt continue().
  const fresh = new AkinatorClient();
  await fresh.start();
}
```

**`start()` blocked on `en`/`ru`.** The snippet above recovers a challenged `continue()`; for a challenged `start()` the same fallback transports apply — and with the default `transport: "auto"` you normally need none of them, because the challenge triggers the mobile fallback automatically (see above). The solver path matters when the web transport is forced (`transport: "web"`) or mobile is unavailable. With a cf-clearance solver service running locally, passing `cfSolverUrl` makes the client solve and retry automatically:

```js
const aki = new AkinatorClient({
  language: "en",
  cfSolverUrl: "http://127.0.0.1:3010",
});
await aki.start(); // on challenge: solver mints clearance, client adopts UA+cookies and retries once
```

The clearance is bound to the egress IP + User-Agent it was minted with and expires — re-solve instead of reusing it from another network, and treat it like a credential.

**Retries.** Transient network errors on safe GETs are retried (`retries`, default `3`): the initial web page load and read-only mobile calls (the instances directory, guess probing). State-changing requests are sent **exactly once** and never retried — that covers web POSTs (`/game`, `/answer`, `/cancel_answer`, `/exclude`, `/choice`) *and* mobile mutating GETs (`answer`, `cancel_answer`, `choice`, `exclusion`), since retrying after a connection drop could apply the same action twice on Akinator. If a mutating mobile call fails ambiguously, the client marks the game unusable and throws `INVALID_STATE` telling you to `start()` again, rather than guessing whether it was applied. Non-200 responses throw an endpoint-specific HTTP error. Example:

```js
const aki = new AkinatorClient({ retries: 5 });
```

**Expired sessions / HTML where JSON was expected.** `answer()` throws `Akinator returned HTML instead of JSON on "/answer". ... Try starting a new game.` Just `start()` again.

**Akinator gives up (`ko`).** `continue()` is not available after KO; call `start()` to begin a new game.

## FAQ

### Does this work behind Cloudflare?

Mostly, yes: `answer()` and `back()` normally pass using `got-scraping`'s browser-like TLS/headers, and `start()` passes on most subdomains. The `en`/`ru` *web* subdomains are currently challenged for plain HTTP clients from many networks, but with the default `transport: "auto"` a challenged web `start()` falls back to the mobile API automatically, so those languages normally just work — no solver, no browser. You only see `ANTI_BOT_CHALLENGE` from `start()` if the web transport is forced (`transport: "web"`), or the mobile fallback is also unavailable, or mid-game on a web-locked game (e.g. `/exclude` from a challenged egress IP). The library does not solve CAPTCHA/Turnstile challenges itself; for the web path, the `cfSolverUrl` solver integration (or the `cookies` option with a browser-minted clearance) covers that (see [Transport options](#continue-and-the-exclude-endpoint)).

### Can I use proxies?

Yes. Any HTTP/HTTPS proxy works during the game (SOCKS5 is not supported yet — see Roadmap):
```js
new AkinatorClient({ proxy: "http://proxy:8080" })
```

If `/exclude` is challenged from your network — or `start()` on `en`/`ru`, which are currently challenged for plain HTTP clients from most networks — see [Transport options](#continue-and-the-exclude-endpoint) for fallback transports (each ScraperAPI request costs 1 credit; a full game plus `continue()` is roughly 15-25 credits). The default direct transport needs no proxy and no credits.

### How fast can I call it?

Akinator may throttle or ban abusive rates. Use one client per game/user (concurrent calls on a client are rejected anyway), don't parallelize answers on the same client, and keep a human pace between answers instead of hammering the endpoints in a tight loop.

### Can I resume a game?

Yes. `toJSON()` serializes the game state, cookies, ScraperAPI sticky-session number, and local back-navigation history. `AkinatorClient.fromJSON()` restores those values so you can keep answering, go back, or call `continue()` on a won game.

Transport credentials are deliberately not serialized. Pass `scraperApiKey` and/or `proxy` again in the second argument to `fromJSON()`. Treat the saved JSON as a secret: it contains live session identifiers and cookies. Note that a restored session also carries its cookies (including any `cf_clearance`) and User-Agent, which are bound to the IP they were minted on — restoring on another machine/network may be challenged again; refresh them there or start fresh.

```js
import fs from "node:fs";

// Save mid-game
fs.writeFileSync("session.json", JSON.stringify(akinator.toJSON()));

// Load later and keep playing
const restored = AkinatorClient.fromJSON(
  JSON.parse(fs.readFileSync("session.json", "utf8")),
  { scraperApiKey: process.env.SCRAPERAPI_KEY }
);
console.log(restored.question);            // same question, same state
await restored.answer(Answers.Yes);

// If the restored game was already won, continue() works directly —
// or through a fallback transport if your network is challenged:
if (restored.won) {
  const next = await restored.continue();
}
```

See `examples/session-persistence.js` (interactive save/resume) and `examples/restore-and-continue.js` (restore then `continue()`, direct by default) for complete examples.

### Which Node.js version is required?

Node.js 18 or higher.

## Contributing

Pull requests are welcome! Feel free to open issues for bugs or feature requests. See [CHANGELOG.md](CHANGELOG.md) for release history.

## Roadmap

- [x] Session persistence
- [x] More examples
- [ ] Browser support
- [ ] SOCKS5 proxy support

## Credits

- [`akipy`](https://github.com/advnpzn/akipy) (Python, MIT) — reference implementation whose mobile transport/workflow informed the mobile backend added here.

## License

MIT
