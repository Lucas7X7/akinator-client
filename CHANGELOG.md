# Changelog

## [Unreleased]

## [1.5.0] - 2026-12-26

### Fixed
- `ANTI_BOT_CHALLENGE` errors are now `retryable: true`: a challenged request never reached the server, so retrying the same call cannot duplicate it. Cookies set by a challenge response no longer overwrite the working cookie jar, so the retry sends the last good cookies.
- `submitWin()` no longer trusts a bare HTTP 200: a challenge page served on `/choice` now throws `ANTI_BOT_CHALLENGE` (retryable) instead of counting as a confirmed win.
- `start()` and the other endpoints now surface a Cloudflare challenge as retryable `ANTI_BOT_CHALLENGE` instead of a bare `HTTP_ERROR` 403: some language subdomains (`en`/`ru`) are challenged already on `GET /`/`POST /game` from many networks, while the others pass direct.

### Added
- `cookies` option to seed the cookie jar (e.g. a browser-harvested `cf_clearance`, together with the matching `ua` and the same egress IP it was minted on); entries are sanitized, and explicit `cookies` passed to `fromJSON()` win over stored ones.
- `AkinatorError.retryAfter` (seconds, parsed from the `Retry-After` response header when present) so callers can back off without digging into transport-specific error shapes.
- `beforeRequest` option: an async hook awaited before every transport request (`GET /` included), for rate limiting/backoff shared across clients without patching private transport internals.
- `cfSolverUrl` option: on an anti-bot challenge, automatically asks a cf-clearance solver service to solve it, applies the returned User-Agent + cookies, and retries the operation once.
- `transport` option (`"web" | "mobile" | "auto"`, default `"auto"`): play the game over Akinator's mobile JSON API (the app's WS servers) instead of the website. With `"auto"`, a web `start()` answered with an anti-bot challenge (e.g. `en`/`ru` from many networks) automatically falls back to mobile before any solver is consulted, so those languages work over plain HTTP with no browser/solvers to run. The active backend is exposed as `client.activeTransport` and persisted in saved sessions.

## [1.4.0] - 2026-12-10

### Added
- `timeout` option (per-request timeout in milliseconds, default 60000) applied to both the direct and ScraperAPI transports.
- `rejectUnauthorized` option to control TLS certificate verification on direct/proxy requests.
- Typed errors: all failures throw `AkinatorError` with a machine-readable `code` (`ANTI_BOT_CHALLENGE`, `HTML_RESPONSE`, `HTTP_ERROR` with `statusCode`, `INVALID_STATE`, `INVALID_OPTIONS`, `INVALID_RESPONSE`, `INVALID_SESSION`, `NETWORK_ERROR`) and a `retryable` flag.
- Operations on a client are serialized: a concurrent second call rejects with `INVALID_STATE` instead of corrupting game state on double-clicks.
- `WinAnswerResult.guess` carries the proposed character on the winning answer.
- Session format version (`version: 1` in `toJSON()`); future versions are rejected by `fromJSON()`. Legacy saves (snapshot-array history) still restore.
- `serialize()` / `AkinatorClient.deserialize()` string forms of `toJSON()`/`fromJSON()`.
- CI workflow running the full check on push and pull requests (Node 20/22/24).

### Changed
- Removed dead internal state (`_initialStep`, snapshot objects that were only counted); the persisted back-history is now a plain counter, and the `QuestionSnapshot` type is no longer exported.
- `winResult` is now `WinResult | undefined` (undefined until the game is won) instead of an empty placeholder object.
- `AnswerResult` is a discriminated union (`QuestionAnswerResult | WinAnswerResult | KoAnswerResult`).
- `language` accepts plain string codes (`"en"`, `"pt"`, ...) in addition to the `Languages` enum, and the constructor validates language, theme, `retries` and `timeout` eagerly.
- `fromJSON()` derives the game URL from the language (never trusts the payload), validates session fields, and explicit options always win over stored ones.
- Direct/proxy requests verify TLS certificates by default (instead of inheriting got-scraping's `rejectUnauthorized: false`). Exception: when a `proxy` is configured, verification defaults to off because fingerprint proxies terminate TLS with their own certificate — the new `rejectUnauthorized` option forces it on. The ScraperAPI sync path always verified via `fetch`.

## [1.3.2] - 2026-12-10

### Fixed
- CommonJS build could not load the ESM-only `got-scraping` dependency at runtime (`require()` of a dynamic `import()`); the CJS output now preserves the native dynamic import, and the exports smoke test exercises client initialization on both builds.
- Examples under `examples/` were broken by the root `"type": "module"` (`require is not defined`); the folder is now marked as CommonJS.
- `continue()` works over the default direct transport in normal conditions (no ScraperAPI/proxy needed); the anti-bot challenge on `/exclude` is IP/network-dependent, so proxy/ScraperAPI are now documented strictly as fallbacks. A `signature` token is never required.

## [1.3.1] - 2026-11-14

### Fixed
- Persist cookies, the ScraperAPI sticky-session number, and the full local navigation history in `toJSON()` / `fromJSON()`.
- Keep the previous win state intact when `/exclude` fails or returns invalid JSON.
- Track `back()` eligibility using local answer history instead of the server's non-monotonic step semantics.
- Reset stale win/KO data when a new game starts and keep win/KO flags mutually exclusive.
- Prevent automatic retries of state-changing POST requests, avoiding duplicate answers after ambiguous network failures.
- Preserve ScraperAPI response headers from the first request and forward cookies consistently.
- Separate ESM and CommonJS package scopes and add runtime entry-point smoke tests.

### Tests and release
- Add automated coverage for persistence, failed `continue()`, multiple `back()` calls, KO recovery, and POST retry behavior.
- Exclude test files from published build output.
- Run tests, both builds, and ESM/CommonJS smoke tests before publishing.

## [1.3.0] - 2026-09-07

### Added
- `ua` option to override the `User-Agent` header (default: Chrome 131)
- `scraperApiKey` and `scraperApiSession` options to route requests through ScraperAPI's sync API and get past the anti-bot check on `continue()` (#3)
- Cookie jar: `Set-Cookie` values are captured and forwarded on subsequent requests
- `continue()` now sends `forward_answer` on `/exclude`, matching the web client

### Fixed
- `continue()` after a win sent a stale `step` to `/exclude`, so Akinator served the anti-bot challenge ("Vital API blocked") instead of JSON. `session`, `signature`, `step` and `progression` are now persisted from every answer response before the win/give-up branches (#3)
- Requests use a constant, consistent User-Agent (`useHeaderGenerator: false`), avoiding mismatched browser header sets that triggered the anti-bot challenge

### Docs
- Document ScraperAPI usage (sync API key and sticky-session proxy) as a way to make `continue()` reliable

## [1.2.4] - 2026-08-27

### Docs
- Document that Akinator's `/exclude` (used by `continue()`) is currently broken server-side; recommend `start()` as a workaround (#3)

## [1.2.3] - 2026-08-27

### Changed
- Detect and report Cloudflare anti-bot challenges distinctly (root cause of `continue()` returning HTML — "Vital API blocked") (#3)

## [1.2.2] - 2026-08-25

### Fixed
- Clear error message when Akinator returns HTML instead of JSON (session expired / proxy interrupted the request)

## [1.2.1] - 2026-08-24

### Fixed
- `proxy` option was forwarded with the wrong option name and rejected by got (`Unexpected option: proxy`). It is now correctly mapped to got-scraping's `proxyUrl` (#2)

## [1.2.0] - 2026-07-16

### Added
- Session persistence: `toJSON()` and `fromJSON()` methods
- Discord bot example with buttons
- Session persistence example (save/load to file)

## [1.1.1] - 2026-07-16

### Fixed
- submitWin redirect loop

## [1.1.0] - 2026-07-16

### Added
- Automatic retry on network errors (configurable via `retries` option)
- HTTP proxy support (via `proxy` option)
- 18 unit tests with vitest
- LICENSE file

### Changed
- Localized answer labels for all 16 languages
- English error messages

## [1.0.0] - 2026-07-16

### Added
- Initial release
- Full game lifecycle: start, answer, back, continue, submitWin
- 16 languages support
- 3 themes: Character, Objects, Animals
- TypeScript with dual ESM/CJS output
- Cloudflare bypass via got-scraping
- Child mode support
