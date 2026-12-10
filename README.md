# akinator-client

[![npm version](https://img.shields.io/npm/v/akinator-client.svg)](https://www.npmjs.com/package/akinator-client)
[![npm downloads](https://img.shields.io/npm/dm/akinator-client.svg)](https://www.npmjs.com/package/akinator-client)
[![license](https://img.shields.io/npm/l/akinator-client.svg)](https://github.com/Lucas7X7/akinator-client/blob/main/LICENSE)
[![typescript](https://img.shields.io/badge/typescript-5.5+-blue.svg)](https://www.typescriptlang.org/)

A modern, fully typed Node.js client for the [Akinator](https://akinator.com/) game.

> **News:** we just passed **1,000 downloads/month** on npm — thank you!
>
> **`continue()` is fixed.** It now works over the default direct transport in normal conditions (no ScraperAPI or proxy needed), the `signature` token is no longer required, and the CommonJS build works again for `require()` users. See [continue() and the /exclude endpoint](#continue-and-the-exclude-endpoint).

## Contents

- [Features](#features)
- [Requirements](#requirements)
- [Quick Start](#quick-start)
- [How the protocol works](#how-the-protocol-works)
- [API Reference](#api-reference)
- [continue() and the /exclude endpoint](#continue-and-the-exclude-endpoint)
- [Error handling and challenges](#error-handling-and-challenges)
- [Full Example](#full-example)
- [Languages](#languages)
- [Themes](#themes)
- [FAQ](#faq)
- [Used By](#used-by)
- [Contributing](#contributing)
- [Roadmap](#roadmap)
- [License](#license)

## Features

- 🚀 Fully typed TypeScript API
- 🌍 16 supported languages
- 🎭 3 game themes
- 🔄 Complete game lifecycle (start, answer, back, continue, win)
- ☁️ Handles Akinator's current web protection flow
- 🔁 Automatic retry on network errors
- 🌐 HTTP proxy support
- 👶 Child mode support
- 💾 Session persistence (save/load games)

## Requirements

- Node.js >= 18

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

// Go back if needed
await akinator.back();

// When Akinator guesses
if (result.won) {
  console.log(akinator.winResult.name);
  await akinator.submitWin();
}
```

## How the protocol works

Akinator's web app is a small state machine. The client reproduces the requests the browser's `scratch.js` makes, so it needs to keep some server-side state consistent. Here is the full flow:

1. `GET /` — loads the page. The server answers with `Set-Cookie` (`SERVERID...`, `GPID`). The client keeps a mini cookie jar and forwards these on every request.
2. `POST /game` with `sid` (theme) and `cm` (child mode) — returns the question page as **HTML** containing the hidden `session` field (the game token). A `signature` field may also be present in older pages, but the web client never sends one back and the server does not require it, so it is not needed.
3. `POST /answer` repeatedly — returns **JSON**. Every answer response advances `step` and `progression`, and may rotate `session`. The client persists both from every response (this is what makes `continue()` and the win flow work later).
4. `POST /exclude` only after a win (see [continue() and /exclude](#continue-and-the-exclude-endpoint)) — returns JSON with a new guess or question while excluding the previous answer.

A `WinResult` is returned by the `/answer` that guessed right. Its payload also contains the **next `step`**; if you don't persist it, the follow-up `/exclude` request is sent with a stale position and the server rejects it. The client handles this automatically since v1.3.0.

The anti-bot protection bites only at `/exclude`, and only sometimes: depending on your IP/network reputation it may serve an HTML "Vital API blocked" challenge page instead of JSON, in which case `continue()` throws a descriptive error (with the win state left intact, so you can retry). The default direct transport passes in normal conditions; datacenter and VPN exits are challenged more often. `start()`, `answer()` and `back()` are not affected.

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
| `language` | `Languages` | `Languages.Portuguese` | Game language |
| `theme` | `Themes` | `Themes.Character` | Game theme |
| `childMode` | `boolean` | `false` | Enable child mode (no explicit content) |
| `proxy` | `string` | - | HTTP proxy URL (e.g. `http://proxy:8080`) |
| `retries` | `number` | `3` | Number of retries for safe GET requests only; state-changing POST requests are never retried automatically |
| `ua` | `string` | Chrome 131 UA | Override the `User-Agent` header |
| `scraperApiKey` | `string` | - | [ScraperAPI](https://www.scraperapi.com/) key. Optional fallback: routes requests through their sync API if `/exclude` is challenged from your network (see [transport options](#continue-and-the-exclude-endpoint)) |
| `scraperApiSession` | `number` | random | Sticky IP session number used with `scraperApiKey` |

### Methods

| Method | Returns | Throws | Description |
|--------|---------|--------|-------------|
| `start()` | `Promise<AnswerResult>` | Theme not available, HTTP error | Start a new game |
| `answer(answer)` | `Promise<AnswerResult>` | Game not started, already guessed | Answer the current question |
| `back()` | `Promise<AnswerResult>` | Game not started, first question | Go back to the previous question |
| `continue()` | `Promise<AnswerResult>` | Game not started, no guess | Continue after a wrong guess |
| `submitWin()` | `Promise<void>` | Game not started, no guess | Confirm a correct guess |

> **Note on `continue()`:** it works with the default direct transport in normal conditions. If your IP/network is challenged by the anti-bot check, it throws a descriptive error and leaves the win state intact so you can retry (optionally via a proxy or ScraperAPI). See [continue() and the /exclude endpoint](#continue-and-the-exclude-endpoint).

`back()` uses a serialized local history stack to prevent going past the first question. The server-provided `step` is preserved exactly; it is not decremented locally. `continue()` only changes local state after a valid `/exclude` response has been parsed, so a failed request leaves the previous guess intact.

### Properties

| Property | Type | Description |
|----------|------|-------------|
| `question` | `string` | Current question |
| `step` | `number` | Current server step value (opaque; the API may increase it after `back()`) |
| `progression` | `number` | Progress (0-100) |
| `won` | `boolean` | Whether Akinator guessed correctly |
| `ko` | `boolean` | Whether Akinator gave up |
| `started` | `boolean` | Whether the game has started |
| `winResult` | `WinResult` | Character data (available when `won` is `true`) |

### Types

```ts
interface AnswerResult {
  won: boolean;
  ko: boolean;
  akitude: string; // Akinator's current reaction/expression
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

## continue() and the /exclude endpoint

`continue()` is called after Akinator guessed a character that is **wrong** (`won === true`). It posts to `/exclude`, which re-runs the algorithm excluding that answer and returns either another guess or a fresh question.

```js
if (akinator.won) {
  const next = await akinator.continue();
  console.log(next.won, next.question); // false, "Is your character a woman?"
}
```

It fails for **two independent reasons**, and you need to understand both:

1. **Stale `step`.** The win response from `/answer` contains the *next* `step` value. The web client sends that value on the follow-up `/exclude`; if the client keeps the old one, the server rejects the request. This was a bug in the library (fixed in v1.3.0) — the exclude body now looks like the browser's:

   ```text
   step=<win response step>&sid=1&cm=false&progression=<last progression>
   session=<session>&forward_answer=1
   ```

   (This mirrors the web client's `continuePartie()` exactly — note there is no `signature` field.)

2. **`forward_answer`.** The browser always sends `forward_answer: 1` on `/exclude`. The library sends it too (v1.3.0). Sending `/exclude` without it is treated as a different (unsupported) call shape.
3. **Anti-bot challenge.** `/exclude` is the only endpoint that checks the client before answering. Depending on your IP/network reputation, the server may answer with an HTML page ("Vital API blocked") instead of JSON, and `continue()` throws a descriptive error. The default direct transport passes in normal conditions; datacenter and VPN exits are challenged more often. When it happens, the previous win state is preserved, so you can retry `continue()` — for example after restoring the session through a proxy or ScraperAPI transport.

### Transport options

The default transport talks directly to `akinator.com` and `continue()` works in normal conditions. Only if `/exclude` is challenged from your network do you need to route through a fallback transport:

| Transport | Enables `continue()` | Behavior |
|-----------|---------------------|----------|
| Default (no options) | ✅ in normal conditions | `got-scraping` talks directly to `akinator.com`. Whether `/exclude` is challenged depends on your IP/network reputation: residential connections normally pass, datacenter and VPN exits are challenged more often. |
| `proxy` (plain HTTP proxy) | depends on the exit node | TCP is routed through the proxy; the TLS handshake happens on the exit side. A generic/datacenter proxy may still get challenged. |
| `proxy` pointing at a [ScraperAPI](https://www.scraperapi.com/) sticky session | ✅ | `http://scraperapi.session_number=123456:KEY@proxy-server.scraperapi.com:8001` — the exit side presents a consistent browser profile and IP, so `/exclude` passes. |
| `scraperApiKey` (sync API) | ✅ | Every request is a `GET`/`POST` to `api.scraperapi.com?api_key=...&url=<target>&session_number=N`, and cookies are forwarded with `keep_headers`. Same effect as above without a proxy layer. |

If `/exclude` gets challenged, these are fallbacks, not requirements:

```js
// Option A – ScraperAPI sync API (simplest)
new AkinatorClient({ scraperApiKey: "YOUR_SCRAPERAPI_KEY" })

// Option B – ScraperAPI proxy with a sticky IP session
new AkinatorClient({
  proxy: "http://scraperapi.session_number=123456:YOUR_SCRAPERAPI_KEY@proxy-server.scraperapi.com:8001",
})
```

Notes that matter in practice:

- Each request against `pt.akinator.com` costs **1 credit** (verified via the `urlcost` endpoint); a full game plus a `continue()` uses roughly 15-25 credits. No Cloudflare/Turnstile bypass is triggered on this domain.
- The sync API (**Option A**) does **not** forward a custom `User-Agent`: ScraperAPI returns HTTP 500 when `keep_headers` is combined with a custom UA header, so the client only forwards cookies through that path.
- Keep the `session_number` sticky across the whole game (the client does this automatically; it picks a random one unless you pass `scraperApiSession`).
- If you cannot or do not want to use a fallback transport, a failed `continue()` preserves the win state, so you can simply retry later — or recover by starting a fresh game with `start()` (see [Error handling and challenges](#error-handling-and-challenges)).

## Error handling and challenges

The client throws `Error`s with actionable messages. A few realistic patterns:

**Anti-bot challenge (most important).** `continue()` throws whenever `/exclude` answers with HTML:

```js
const aki = new AkinatorClient();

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

**Retries.** Transient network errors on the initial page GET are retried (`retries`, default `3`). State-changing POSTs (`/game`, `/answer`, `/cancel_answer`, `/exclude`, `/choice`) are sent once: retrying after a connection drop could apply the same action twice on Akinator. Non-200 responses throw an endpoint-specific HTTP error. Example:

```js
const aki = new AkinatorClient({ retries: 5 });
```

**Expired sessions / HTML where JSON was expected.** `answer()` throws `Akinator returned HTML instead of JSON on "/answer". ... Try starting a new game.` Just `start()` again.

**Akinator gives up (`ko`).** `continue()` is not available after KO; call `start()` to begin a new game.

**Wrong guess recovery if your network gets challenged.** If `continue()` throws the anti-bot error, treat a wrong guess like a loss and start over:

```js
if (akinator.won) {
  console.log(`I thought of: ${akinator.winResult.name}`);
  const correct = await ask("Was that right? (y/n)");
  if (correct !== "y") await akinator.start(); // start over instead of continue()
}
```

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
await akinator.start();
console.log(`\n${akinator.question}\n`);

while (!akinator.won && !akinator.ko) {
  console.log("0 - Yes | 1 - No | 2 - Don't know | 3 - Probably yes | 4 - Probably no | b - Back");
  const input = await ask("\nAnswer: ");

  if (input.trim().toLowerCase() === "b") {
    const prev = await akinator.back();
    console.log(`\n${prev.question}\n`);
    continue;
  }

  const idx = parseInt(input, 10);
  if (isNaN(idx) || idx < 0 || idx > 4) continue;

  const answers = [Answers.Yes, Answers.No, Answers.IDontKnow, Answers.Probably, Answers.ProbablyNot];
  const result = await akinator.answer(answers[idx]);
  console.log(`\n(${result.step}/100 | ${result.progression.toFixed(1)}%) ${result.question}\n`);
}

if (akinator.ko) {
  console.log("Akinator couldn't guess! You won!");
} else {
  const win = akinator.winResult;
  console.log(`Akinator guessed: ${win.name}`);
  console.log(`Description: ${win.description}`);

  const confirm = await ask("\nCorrect? (y/n): ");
  if (confirm.trim().toLowerCase() === "y") {
    await akinator.submitWin();
    console.log("Confirmed!");
  } else {
    console.log("\nStarting a new game...\n");
    await akinator.start();
    await ask("\nAsk your next character!\n");
  }
}

rl.close();
```

Run with: `npx tsx example.js`

## Languages

| Code | Language | Available Themes |
|------|----------|------------------|
| `en` | English | Character, Animals, Objects |
| `fr` | Français | Character, Animals, Objects |
| `de` | Deutsch | Character, Animals |
| `es` | Español | Character, Animals |
| `it` | Italiano | Character, Animals |
| `jp` | 日本語 | Character, Animals |
| `pt` | Português | Character |
| `ar` | العربية | Character |
| `cn` | 中文 | Character |
| `il` | עברית | Character |
| `kr` | 한국어 | Character |
| `nl` | Nederlands | Character |
| `pl` | Polski | Character |
| `ru` | Русский | Character |
| `tr` | Türkçe | Character |
| `id` | Bahasa Indonesia | Character |

## Themes

| Theme | ID | Description |
|-------|-----|-------------|
| `Themes.Character` | 1 | Guess a character (default) |
| `Themes.Objects` | 2 | Guess an object |
| `Themes.Animals` | 14 | Guess an animal |

## FAQ

### Does this work behind Cloudflare?

Yes. The library uses `got-scraping` to handle Akinator's current web protection flow automatically during the game.

### Can I use proxies?

Yes. Any HTTP proxy works during the game:
```js
new AkinatorClient({ proxy: "http://proxy:8080" })
```

If `/exclude` is challenged from your network, a fallback is routing through a proxy whose exit node presents a real browser fingerprint (see [Transport options](#continue-and-the-exclude-endpoint)). The validated recipes are a [ScraperAPI](https://www.scraperapi.com/) sticky-session proxy or its sync API key; each request against `pt.akinator.com` costs 1 credit, so a full game with `continue()` uses roughly 15-25 credits through them. The default direct transport needs no proxy and no credits.

### Can I resume a game?

Yes. `toJSON()` serializes the game state, cookies, ScraperAPI sticky-session number, and local back-navigation history. `AkinatorClient.fromJSON()` restores those values so you can keep answering, go back, or call `continue()` on a won game.

Transport credentials are deliberately not serialized. Pass `scraperApiKey` and/or `proxy` again in the second argument to `fromJSON()`. Treat the saved JSON as a secret: it contains live session identifiers and cookies.

```js
const fs = require("fs");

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

## Used By

Projects using `akinator-client`:

- **[Akino](https://github.com/adproqwq/Akino)** — A third-party Akinator desktop app (Electron + Vue, Material You design).
- **[akinator-bot](https://github.com/Miura55/akinator-bot)** — A LINE bot that plays Akinator (Node.js, with AWS DynamoDB).

Using `akinator-client` in your project? Open a pull request to add it here.

## Contributing

Pull requests are welcome! Feel free to open issues for bugs or feature requests.

## Roadmap

- [x] Session persistence
- [x] More examples
- [ ] Browser support
- [ ] SOCKS5 proxy support

## License

MIT
