import { Languages, LanguageCode, Themes, Answers, AVAILABLE_THEMES, ANSWER_LABELS, REGIONS } from "./storage.js";

export type { LanguageCode };

export class AkinatorError extends Error {
  readonly code: AkinatorErrorCode;
  readonly statusCode?: number;
  readonly retryable: boolean;
  /** Seconds to wait before retrying, parsed from a `Retry-After` response header when the server sent one. */
  readonly retryAfter?: number;

  constructor(
    message: string,
    code: AkinatorErrorCode,
    options: { statusCode?: number; retryable?: boolean; cause?: unknown; retryAfter?: number } = {}
  ) {
    super(message);
    this.name = "AkinatorError";
    this.code = code;
    this.statusCode = options.statusCode;
    this.retryable = options.retryable ?? false;
    if (options.retryAfter !== undefined && Number.isFinite(options.retryAfter) && options.retryAfter >= 0) {
      this.retryAfter = options.retryAfter;
    }
    if (options.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

export type AkinatorErrorCode =
  | "ANTI_BOT_CHALLENGE"
  | "HTML_RESPONSE"
  | "HTTP_ERROR"
  | "INVALID_STATE"
  | "INVALID_OPTIONS"
  | "INVALID_RESPONSE"
  | "INVALID_SESSION"
  | "NETWORK_ERROR";

export interface WinResult {
  propositionId: number;
  basePropositionId: number;
  submittedBy: string;
  name: string;
  pictureUrl: string;
  description: string;
}

export interface AnswerResultBase {
  won: boolean;
  ko: boolean;
  akitude: string;
  step: number;
  progression: number;
}

export interface QuestionAnswerResult extends AnswerResultBase {
  won: false;
  ko: false;
  question: string;
  answers: string[];
}

export interface WinAnswerResult extends AnswerResultBase {
  won: true;
  ko: false;
  /** The question that led to the proposal (kept for backward compatibility). */
  question: string;
  answers: string[];
  /** The character Akinator proposed. */
  guess: WinResult;
}

export interface KoAnswerResult extends AnswerResultBase {
  won: false;
  ko: true;
  question: string;
  answers: string[];
}

export type AnswerResult = QuestionAnswerResult | WinAnswerResult | KoAnswerResult;

export interface SessionData {
  /** Serialization format version written by toJSON(). Missing in legacy saves. */
  version?: number;
  session: string;
  signature?: string;
  url: string;
  identifiant: string;
  question: string;
  step: number;
  progression: number;
  stepLastProposition: string;
  akitude: string;
  won: boolean;
  ko: boolean;
  started: boolean;
  language: Languages;
  theme: Themes;
  childMode: boolean;
  idProposition: string;
  idBaseProposition: string;
  nameProposition: string;
  descriptionProposition: string;
  photo: string;
  pseudo: string;
  flagPhoto: number;
  cookies?: Record<string, string>;
  scraperApiSession?: number;
  userAgent?: string;
  /**
   * Number of answers that can still be undone with back().
   * Legacy saves (pre-1.4.0) stored an array of snapshots here;
   * fromJSON() accepts both shapes and reads only its length.
   */
  history?: number;
}

export interface AkinatorOptions {
  language?: Languages | LanguageCode;
  childMode?: boolean;
  theme?: Themes;
  proxy?: string;
  retries?: number;
  /** Per-request timeout in milliseconds (default 60000). */
  timeout?: number;
  /**
   * Verify TLS certificates on direct/proxy requests.
   * Defaults to true for direct connections. When `proxy` is set it
   * defaults to false, because fingerprint proxies (e.g. ScraperAPI
   * sticky sessions) terminate TLS with their own certificate;
   * set this to true explicitly to verify even through a proxy.
   */
  rejectUnauthorized?: boolean;
  ua?: string;
  /**
   * Initial cookie jar entries, e.g. a `cf_clearance` cookie harvested
   * from a real browser on the same egress IP. A clearance cookie is
   * bound to the IP, User-Agent and TLS fingerprint that solved it, so
   * set `ua` to that browser's exact User-Agent string too.
   */
  cookies?: Record<string, string>;
  /**
   * Awaited before every transport request (including the initial
   * `GET /`). Use it for rate limiting/backoff shared across many
   * clients: the hook closes over your own limiter, so a single
   * limiter instance serves every client that passes it.
   */
  beforeRequest?: BeforeRequestHook;
  /**
   * Base URL of an external cf-clearance solver service (see the
   * companion `akinator-cf-solver` repo). When a request is answered
   * with an anti-bot challenge, the client asks `<cfSolverUrl>/managed`
   * to solve it, applies the returned User-Agent + cookies, and retries
   * the operation once. The solver must run on the same egress IP the
   * client replays from (or behind the same proxy), because
   * `cf_clearance` is bound to IP + User-Agent + TLS fingerprint.
   */
  cfSolverUrl?: string;
  scraperApiKey?: string;
  scraperApiSession?: number;
}

export interface BeforeRequestInfo {
  method: "GET" | "POST";
  url: string;
}

export type BeforeRequestHook = (info: BeforeRequestInfo) => Promise<void> | void;

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const COOKIE_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

// Cookie names/values end up in a raw Cookie header we build by hand,
// so anything that could break out of its pair is dropped.
function sanitizeCookies(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  for (const [name, value] of Object.entries(input as Record<string, unknown>)) {
    if (COOKIE_NAME_RE.test(name) && typeof value === "string" && !/[\s;,]/.test(value)) {
      out[name] = value;
    }
  }
  return out;
}

// Retry-After can be delta-seconds or an HTTP-date; normalize to seconds.
function parseRetryAfter(headers: any): number | undefined {
  const raw = headers?.["retry-after"] ?? headers?.["Retry-After"];
  if (raw === undefined || raw === null) return undefined;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) return secs;
  const date = Date.parse(String(raw));
  return Number.isFinite(date) ? Math.max(0, (date - Date.now()) / 1000) : undefined;
}

function extractGameValue(html: string, field: string): string | undefined {
  const escapedField = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

  const patterns = [
    new RegExp(`localStorage\\.setItem\\(['"]${escapedField}['"],\\s*['"]([^'"]+)['"]\\)`),
    new RegExp(`#${escapedField}['"]\\)\\.val\\(['"]([^'"]+)['"]\\)`),
    new RegExp(
      `<input\\b(?=[^>]*\\b(?:name|id)=["']${escapedField}["'])(?=[^>]*\\bvalue=["']([^"']+)["'])[^>]*>`,
      "i"
    ),
  ];

  for (const pattern of patterns) {
    const match = html.match(pattern);
    if (match?.[1]) return match[1];
  }

  return undefined;
}

type GotScraping = typeof import("got-scraping").gotScraping;

/** Shape of the JSON payloads Akinator returns from /answer, /cancel_answer and /exclude. */
interface AkinatorResponse {
  session?: string;
  identifiant?: string;
  signature?: string;
  step_last_proposition?: string;
  step?: number | string;
  progression?: number | string;
  akitude?: string;
  completion?: string;
  question?: string;
  id_proposition?: string | number;
  id_base_proposition?: string | number;
  name_proposition?: string;
  description_proposition?: string;
  pseudo?: string;
  photo?: string;
  flag_photo?: number | string;
}

export class AkinatorClient {
  private _session = "";
  private _signature = "";
  private _url = "";
  private _identifiant = "";

  private _akitude = "";
  private _progression = 0;
  private _question = "";
  private _step = 0;
  private _history = 0;
  private _stepLastProposition = "";

  private _idProposition = "";
  private _idBaseProposition = "";
  private _nameProposition = "";
  private _descriptionProposition = "";
  private _photo = "";
  private _pseudo = "";
  private _flagPhoto = 0;

  private _won = false;
  private _ko = false;
  private _started = false;

  private _language: Languages;
  private _childMode: boolean;
  private _theme: Themes;
  private _proxy?: string;
  private _retries: number;
  private _timeout: number;
  private _rejectUnauthorized: boolean;
  private _busy = false;
  private _ua: string;
  private _beforeRequest?: BeforeRequestHook;
  private _cfSolverUrl?: string;
  private _scraperApiKey?: string;
  private _scraperApiSession: number;

  private _got!: GotScraping;
  private _cookies: Record<string, string> = {};

  get question(): string { return this._question; }
  get step(): number { return this._step; }
  get progression(): number { return this._progression; }
  get won(): boolean { return this._won; }
  get ko(): boolean { return this._ko; }
  get started(): boolean { return this._started; }
  get language(): Languages { return this._language; }
  get theme(): Themes { return this._theme; }
  get childMode(): boolean { return this._childMode; }

  get answers(): string[] {
    return ANSWER_LABELS[this._language] ?? ANSWER_LABELS[Languages.English];
  }

  get winResult(): WinResult | undefined {
    if (!this._won) return undefined;
    return {
      propositionId: Number(this._idProposition),
      basePropositionId: Number(this._idBaseProposition),
      submittedBy: this._pseudo,
      name: this._nameProposition,
      pictureUrl: this._photo,
      description: this._descriptionProposition,
    };
  }

  constructor(options: AkinatorOptions = {}) {
    this._language = (options.language ?? Languages.Portuguese) as Languages;
    if (!REGIONS.includes(this._language)) {
      throw new AkinatorError(
        `Invalid language "${String(options.language)}". Expected one of: ${REGIONS.join(", ")}.`,
        "INVALID_OPTIONS"
      );
    }
    this._childMode = options.childMode ?? false;
    this._theme = options.theme ?? Themes.Character;
    if (![Themes.Character, Themes.Objects, Themes.Animals].includes(this._theme)) {
      throw new AkinatorError(
        `Invalid theme "${String(options.theme)}". Expected one of: 1 (Character), 2 (Objects), 14 (Animals).`,
        "INVALID_OPTIONS"
      );
    }
    this._proxy = options.proxy;
    this._retries = options.retries ?? 3;
    if (!Number.isInteger(this._retries) || this._retries < 0) {
      throw new AkinatorError("retries must be a non-negative integer.", "INVALID_OPTIONS");
    }
    this._timeout = options.timeout ?? 60000;
    if (!Number.isFinite(this._timeout) || this._timeout <= 0) {
      throw new AkinatorError("timeout must be a positive number of milliseconds.", "INVALID_OPTIONS");
    }
    this._rejectUnauthorized = options.rejectUnauthorized ?? !options.proxy;
    this._ua = options.ua ?? DEFAULT_UA;
    this._cookies = sanitizeCookies(options.cookies);
    this._beforeRequest = options.beforeRequest;
    this._cfSolverUrl = options.cfSolverUrl?.replace(/\/+$/, "") || undefined;
    this._scraperApiKey = options.scraperApiKey;
    this._scraperApiSession =
      options.scraperApiSession ?? Math.floor(Math.random() * 1_000_000_000);
  }

  toJSON(): SessionData {
    return {
      version: 1,
      session: this._session,
      ...(this._signature ? { signature: this._signature } : {}),
      url: this._url,
      identifiant: this._identifiant,
      question: this._question,
      step: this._step,
      progression: this._progression,
      stepLastProposition: this._stepLastProposition,
      akitude: this._akitude,
      won: this._won,
      ko: this._ko,
      started: this._started,
      language: this._language,
      theme: this._theme,
      childMode: this._childMode,
      idProposition: this._idProposition,
      idBaseProposition: this._idBaseProposition,
      nameProposition: this._nameProposition,
      descriptionProposition: this._descriptionProposition,
      photo: this._photo,
      pseudo: this._pseudo,
      flagPhoto: this._flagPhoto,
      cookies: { ...this._cookies },
      scraperApiSession: this._scraperApiSession,
      userAgent: this._ua,
      history: this._history,
    };
  }

  /** Serialize the game state to a portable JSON string (treat it as a secret). */
  serialize(): string {
    return JSON.stringify(this.toJSON());
  }

  static fromJSON(data: SessionData, options?: AkinatorOptions): AkinatorClient {
    const raw: any = data;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new AkinatorError("Invalid session data: expected an object produced by toJSON().", "INVALID_SESSION");
    }
    if (raw.version !== undefined && !(Number.isFinite(Number(raw.version)) && Number(raw.version) >= 1 && Number(raw.version) <= 1)) {
      throw new AkinatorError(
        `Invalid session data: unsupported version "${String(raw.version)}".`,
        "INVALID_SESSION"
      );
    }

    const language = options?.language ?? raw.language;
    if (!Object.values(Languages).includes(language as Languages)) {
      throw new AkinatorError(
        `Invalid session data: unsupported language "${String(language)}".`,
        "INVALID_SESSION"
      );
    }
    const theme = options?.theme ?? raw.theme;
    if (![Themes.Character, Themes.Objects, Themes.Animals].includes(theme as Themes)) {
      throw new AkinatorError(
        `Invalid session data: unsupported theme "${String(theme)}".`,
        "INVALID_SESSION"
      );
    }

    const client = new AkinatorClient({
      language,
      childMode: options?.childMode ?? Boolean(raw.childMode),
      theme,
      ...options,
    });

    const asString = (v: unknown): string => (typeof v === "string" ? v : "");
    const asFiniteNumber = (v: unknown): number => {
      const n = Number(v);
      return Number.isFinite(n) ? n : 0;
    };

    client._session = asString(raw.session);
    client._signature = asString(raw.signature);
    // The URL is derived from the (allowlisted) language, never taken
    // from the payload — a crafted session JSON must not be able to
    // point requests at an arbitrary host.
    client._url = `https://${client._language}.akinator.com`;
    client._identifiant = asString(raw.identifiant);
    client._question = asString(raw.question);
    client._step = asFiniteNumber(raw.step);
    client._progression = asFiniteNumber(raw.progression);
    client._stepLastProposition = asString(raw.stepLastProposition);
    client._akitude = asString(raw.akitude);
    client._ko = Boolean(raw.ko);
    client._won = Boolean(raw.won) && !client._ko;
    client._started = Boolean(raw.started);
    client._idProposition = asString(raw.idProposition);
    client._idBaseProposition = asString(raw.idBaseProposition);
    client._nameProposition = asString(raw.nameProposition);
    client._descriptionProposition = asString(raw.descriptionProposition);
    client._photo = asString(raw.photo);
    client._pseudo = asString(raw.pseudo);
    client._flagPhoto = asFiniteNumber(raw.flagPhoto);

    client._cookies = sanitizeCookies(raw.cookies);

    // Explicit options always win over values stored in the session.
    Object.assign(client._cookies, sanitizeCookies(options?.cookies));
    if (options?.scraperApiSession === undefined && Number.isFinite(Number(raw.scraperApiSession))) {
      client._scraperApiSession = Number(raw.scraperApiSession);
    }
    if (options?.ua === undefined && typeof raw.userAgent === "string" && raw.userAgent) {
      client._ua = raw.userAgent;
    }

    client._history = Array.isArray(raw.history)
      ? raw.history.length
      : Math.max(0, Math.floor(asFiniteNumber(raw.history)));
    return client;
  }

  /** Restore a client from a string produced by serialize(). */
  static deserialize(serialized: string, options?: AkinatorOptions): AkinatorClient {
    let data: unknown;
    try {
      data = JSON.parse(serialized);
    } catch (error) {
      throw new AkinatorError("Invalid session data: not valid JSON.", "INVALID_SESSION", {
        cause: error,
      });
    }
    return AkinatorClient.fromJSON(data as SessionData, options);
  }

  private async _init(): Promise<void> {
    if (!this._got) {
      const mod = await import("got-scraping");
      this._got = mod.gotScraping;
    }
  }

  private _httpError(message: string, statusCode: number, headers?: any): AkinatorError {
    return new AkinatorError(message, "HTTP_ERROR", {
      statusCode,
      retryable: statusCode === 429 || statusCode >= 500,
      retryAfter: parseRetryAfter(headers),
    });
  }

  private _asNetworkError(error: unknown, retryable: boolean): AkinatorError {
    if (error instanceof AkinatorError) return error;
    const retryAfter = parseRetryAfter(
      (error as any)?.response?.headers ?? (error as any)?.headers
    );
    return new AkinatorError(
      error instanceof Error ? error.message : String(error),
      "NETWORK_ERROR",
      { retryable, cause: error, retryAfter }
    );
  }

  private async _withOperationLock<T>(operation: () => Promise<T>): Promise<T> {
    if (this._busy) {
      throw new AkinatorError(
        "Another operation is already in progress on this client. Await the current call first.",
        "INVALID_STATE"
      );
    }
    this._busy = true;
    try {
      return await operation();
    } finally {
      this._busy = false;
    }
  }

  private async _requestWithRetry<T>(fn: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= this._retries; attempt++) {
      try {
        return await fn();
      } catch (error) {
        lastError = error;
        if (attempt < this._retries) {
          await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
        }
      }
    }
    throw lastError instanceof AkinatorError
      ? lastError
      : this._asNetworkError(lastError, true);
  }

  private _cookieHeader(): string {
    const names = Object.keys(this._cookies);
    if (names.length === 0) return "";
    return names.map((n) => `${n}=${this._cookies[n]}`).join("; ");
  }

  private _captureSetCookies(headers: any): void {
    const raw = headers?.["set-cookie"] ?? headers?.["Set-Cookie"];
    if (!raw) return;
    const list = Array.isArray(raw)
      ? raw
      : typeof raw === "string"
        ? raw.split(/,(?=\s*[^;,=\s]+=[^;,]*)/)
        : [];
    for (const item of list) {
      if (typeof item !== "string") continue;
      const match = item.trim().match(/^([^=;]+)=([^;]*)/);
      if (match) this._cookies[match[1].trim()] = match[2].trim();
    }
  }

  private async _scraperApiCall(
    method: "GET" | "POST",
    url: string,
    body?: string
  ): Promise<{ statusCode: number; body: string; headers: Record<string, string | string[] | undefined> }> {
    const api = new URL("https://api.scraperapi.com");
    api.searchParams.set("api_key", this._scraperApiKey!);
    api.searchParams.set("url", url);
    api.searchParams.set("session_number", String(this._scraperApiSession));
    api.searchParams.set("keep_headers", "true");
    const cookie = this._cookieHeader();
    const headers: Record<string, string> = {};
    if (cookie) headers["cookie"] = cookie;
    const init: RequestInit = { method, headers, signal: AbortSignal.timeout(this._timeout) };
    if (method === "POST") {
      headers["content-type"] = "application/x-www-form-urlencoded";
      init.body = body ?? "";
    }
    const res = await fetch(api, init);
    const responseHeaders = res.headers as Headers & { getSetCookie?: () => string[] };
    const setCookies = responseHeaders.getSetCookie?.() ?? responseHeaders.get("set-cookie") ?? undefined;
    return {
      statusCode: res.status,
      body: await res.text(),
      headers: { "set-cookie": setCookies },
    };
  }

  private async _get(url: string): Promise<{ statusCode: number; body: unknown; headers: any }> {
    if (this._scraperApiKey) {
      return this._requestWithRetry(async () => {
        await this._beforeRequest?.({ method: "GET", url });
        const res = await this._scraperApiCall("GET", url);
        this._captureCookies(res.headers, res.body);
        return res;
      });
    }
    await this._init();
    return this._requestWithRetry(async () => {
      await this._beforeRequest?.({ method: "GET", url });
      const res = await this._got({
        url,
        throwHttpErrors: false,
        // got-scraping defaults to rejectUnauthorized:false; verify
        // the server certificate like a normal HTTPS client would.
        https: { rejectUnauthorized: this._rejectUnauthorized },
        timeout: { request: this._timeout },
        headers: {
          "user-agent": this._ua,
          ...(this._cookieHeader() ? { cookie: this._cookieHeader() } : {}),
        },
        context: { useHeaderGenerator: false },
        ...(this._proxy ? { proxyUrl: this._proxy } : {}),
      });
      this._captureCookies(res.headers, res.body);
      return res;
    });
  }

  private _isChallengeBody(body: unknown): boolean {
    const text = String(body ?? "");
    return text.includes("challenge-platform") || text.includes("Vml0YWwgQVBJIGJsb2NrZWQ");
  }

  // A challenge can arrive with any status (403, or even 200 as an
  // interstitial), so endpoints must check the body/header before
  // treating the status code as the verdict. Without this, /game (and
  // /answer etc. on a challenged network) surfaced a bare HTTP_ERROR
  // that hid the real cause. Some language subdomains (en/ru) are
  // challenged far more often than others from the same client.
  private _assertNotChallenged(
    res: { statusCode?: number; body: unknown; headers: any },
    endpoint: string
  ): void {
    const mitigated = String(res.headers?.["cf-mitigated"] ?? res.headers?.["Cf-Mitigated"] ?? "");
    // A successful game page legitimately embeds challenge-platform
    // scripts, so substring-only detection false-positives on 200s:
    // require the mitigation header, the interstitial title, or an
    // error status carrying the challenge markers.
    const text = String(res.body ?? "");
    const isChallenge =
      mitigated.includes("challenge") ||
      text.includes("Just a moment") ||
      ((res.statusCode ?? 0) >= 400 && this._isChallengeBody(res.body));
    if (!isChallenge) return;
    throw new AkinatorError(
      `Akinator served an anti-bot challenge ("Vital API blocked"/Cloudflare) on "${endpoint}" instead of the game page. Whether this triggers depends on your IP/network reputation and language subdomain (en/ru are challenged more often); the default direct transport normally passes on the others. If it keeps happening, try another language subdomain, retry from a new session, route through a proxy / pass a ScraperAPI key via the "scraperApiKey" option, or supply a browser-harvested cf_clearance cookie via the "cookies" option together with that browser's exact "ua".`,
      "ANTI_BOT_CHALLENGE",
      { retryable: true, retryAfter: parseRetryAfter(res.headers) }
    );
  }

  // Ask the configured cf-clearance solver service to mint a clearance
  // for the current language subdomain, then adopt its User-Agent and
  // cookies. The clearance is bound to the IP that solved it, so the
  // service must share this client's egress (same machine, or the same
  // proxy passed via the `proxy` option on both sides).
  private async _solveChallenge(): Promise<void> {
    const base = this._cfSolverUrl as string;
    const target = this._url ? `${this._url}/` : `https://${this._language}.akinator.com/`;
    let res: Response;
    try {
      res = await fetch(`${base}/managed`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: target }),
        // Solving takes longer than a normal request (browser launch +
        // challenge); don't reuse the per-request timeout for it.
        signal: AbortSignal.timeout(Math.max(this._timeout, 180_000)),
      });
    } catch (error) {
      throw new AkinatorError(
        `Could not reach the cfSolverUrl service at ${base}: ${error instanceof Error ? error.message : String(error)}`,
        "ANTI_BOT_CHALLENGE",
        { retryable: true, cause: error }
      );
    }
    let data: any;
    try {
      data = await res.json();
    } catch {
      throw new AkinatorError(
        `cfSolverUrl service at ${base} returned HTTP ${res.status} without a JSON body.`,
        "ANTI_BOT_CHALLENGE",
        { retryable: true }
      );
    }
    if (!res.ok || data?.ok !== true) {
      throw new AkinatorError(
        `cfSolverUrl service at ${base} failed (HTTP ${res.status})${data?.error ? `: ${data.error}` : ""}`,
        "ANTI_BOT_CHALLENGE",
        { retryable: true }
      );
    }

    const host = (() => { try { return new URL(target).hostname; } catch { return ""; } })();
    const jar: Record<string, string> = {};
    const entries: Array<[string, unknown]> = [];
    if (Array.isArray(data.cookies)) {
      for (const c of data.cookies) {
        if (!c || typeof c !== "object") continue;
        const domain = String(c.domain ?? "").replace(/^\./, "");
        if (domain && host && !(host === domain || host.endsWith(`.${domain}`) || domain.endsWith(".akinator.com"))) continue;
        entries.push([String(c.name), c.value]);
      }
    }
    if (!entries.some(([name]) => name === "cf_clearance") && typeof data.cf_clearance === "string") {
      entries.push(["cf_clearance", data.cf_clearance]);
    }
    if (entries.length === 0 && typeof data.cookieHeader === "string") {
      for (const pair of data.cookieHeader.split(";")) {
        const eq = pair.indexOf("=");
        if (eq > 0) entries.push([pair.slice(0, eq).trim(), pair.slice(eq + 1).trim()]);
      }
    }
    Object.assign(jar, sanitizeCookies(Object.fromEntries(entries)));
    if (Object.keys(jar).length === 0) {
      throw new AkinatorError(
        `cfSolverUrl service at ${base} returned no usable cookies.`,
        "ANTI_BOT_CHALLENGE",
        { retryable: true }
      );
    }
    Object.assign(this._cookies, jar);
    if (typeof data.userAgent === "string" && data.userAgent) {
      this._ua = data.userAgent;
    }
  }

  // A challenged request never reached Akinator (the assert runs before
  // any state mutation), so retrying the same operation once after a
  // successful solve cannot duplicate it.
  private async _withChallengeFallback<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (!this._cfSolverUrl || !(error instanceof AkinatorError) || error.code !== "ANTI_BOT_CHALLENGE") {
        throw error;
      }
      await this._solveChallenge();
      return operation();
    }
  }

  // Cookies from a challenge response (e.g. a fresh __cf_bm issued by
  // the block page) must not overwrite the jar that was working —
  // otherwise the retry sends the blocker's cookie instead of the
  // session's last good one.
  private _captureCookies(headers: any, body: unknown): void {
    if (!this._isChallengeBody(body)) this._captureSetCookies(headers);
  }

  private _parseJson(body: string, endpoint: string): any {
    const trimmed = body.trimStart();
    if (trimmed.charAt(0) === "<") {
      const isChallenge = this._isChallengeBody(body);
      if (isChallenge) {
        // Blocked at the edge: the request never reached Akinator, so
        // retrying the same payload cannot duplicate it — this is the
        // one POST where a retry is provably safe.
        throw new AkinatorError(
          `Akinator served an anti-bot challenge ("Vital API blocked"/Cloudflare) on "${endpoint}" instead of JSON. Whether this triggers depends on your IP/network reputation (datacenter and VPN exits are challenged more often); the default direct transport normally passes. If it keeps happening, retry from a new session, or route through a proxy / pass a ScraperAPI key via the "scraperApiKey" option.`,
          "ANTI_BOT_CHALLENGE",
          { retryable: true }
        );
      }
      throw new AkinatorError(
        `Akinator returned HTML instead of JSON on "${endpoint}". This usually means the session expired or your proxy interrupted the request. Try starting a new game.`,
        "HTML_RESPONSE",
        { retryable: false }
      );
    }
    return JSON.parse(trimmed);
  }

  private async _post(url: string, body: Record<string, string | number | boolean>, options: { followRedirect?: boolean } = {}): Promise<any> {
    const formBody = new URLSearchParams();
    for (const [key, value] of Object.entries(body)) {
      formBody.append(key, String(value));
    }
    if (this._scraperApiKey) {
      try {
        await this._beforeRequest?.({ method: "POST", url });
        const res = await this._scraperApiCall("POST", url, formBody.toString());
        this._captureCookies(res.headers, res.body);
        return res;
      } catch (error) {
        // POSTs mutate server state; a timeout/drop is ambiguous, so
        // callers must not blindly retry a state-changing request.
        throw this._asNetworkError(error, false);
      }
    }
    await this._init();
    try {
      await this._beforeRequest?.({ method: "POST", url });
    } catch (error) {
      throw this._asNetworkError(error, false);
    }
    const res = await this._got({
        url,
        method: "POST",
        body: formBody.toString(),
        // See _get() on TLS verification defaults.
        https: { rejectUnauthorized: this._rejectUnauthorized },
        timeout: { request: this._timeout },
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "user-agent": this._ua,
          ...(this._cookieHeader() ? { cookie: this._cookieHeader() } : {}),
        },
        throwHttpErrors: false,
        followRedirect: options.followRedirect ?? true,
        context: { useHeaderGenerator: false },
        ...(this._proxy ? { proxyUrl: this._proxy } : {}),
      }).catch((error: unknown) => {
        throw this._asNetworkError(error, false);
      });
    this._captureCookies(res.headers, res.body);
    return res;
  }

  private _clearGameState(): void {
    this._session = "";
    this._signature = "";
    this._identifiant = "";
    this._akitude = "";
    this._progression = 0;
    this._question = "";
    this._step = 0;
    this._stepLastProposition = "";
    this._idProposition = "";
    this._idBaseProposition = "";
    this._nameProposition = "";
    this._descriptionProposition = "";
    this._photo = "";
    this._pseudo = "";
    this._flagPhoto = 0;
    this._won = false;
    this._ko = false;
    this._started = false;
    this._history = 0;
  }

  async start(): Promise<AnswerResult> {
    return this._withOperationLock(() => this._withChallengeFallback(() => this._start()));
  }

  private async _start(): Promise<AnswerResult> {
    const available = AVAILABLE_THEMES[this._language];
    if (!available || !available.includes(this._theme)) {
      throw new AkinatorError(
        `Theme "${Themes[this._theme]}" is not available for language "${this._language}".`,
        "INVALID_OPTIONS"
      );
    }

    this._clearGameState();
    this._url = `https://${this._language}.akinator.com`;
    this._assertNotChallenged(await this._get(this._url + "/"), "/");

    const res = await this._post(this._url + "/game", { sid: this._theme, cm: this._childMode });
    this._assertNotChallenged(res, "/game");
    if (res.statusCode !== 200) throw this._httpError(`HTTP error starting game: ${res.statusCode}`, res.statusCode, res.headers);

    const html = String(res.body);
    const session = extractGameValue(html, "session");
    if (!session) throw new AkinatorError("Failed to extract session from HTML response.", "INVALID_RESPONSE");

    const question = html.match(/<p\b[^>]*\bid=["']question-label["'][^>]*>(.*?)<\/p>/is)?.[1]?.trim() ?? "";
    const initialStepValue = Number(extractGameValue(html, "step"));
    const initialProgressionValue = Number(extractGameValue(html, "progression"));
    const akitudeTag = html.match(/<img\b(?=[^>]*\bid=["']akitude["'])[^>]*>/i)?.[0];
    const akitudeSrc = akitudeTag?.match(/\bsrc=["']([^"']+)["']/i)?.[1];

    this._session = session;
    this._signature = extractGameValue(html, "signature") ?? "";
    this._question = question;
    this._identifiant = extractGameValue(html, "identifiant") ?? "";
    this._step = Number.isFinite(initialStepValue) ? initialStepValue : 0;
    this._progression = Number.isFinite(initialProgressionValue) ? initialProgressionValue : 0;
    this._akitude = akitudeSrc?.split(/[?#]/)[0].split("/").pop() || "defi.png";
    this._started = true;

    return {
      won: false, ko: false, akitude: this._akitude,
      step: this._step, progression: this._progression,
      question: this._question, answers: this.answers,
    };
  }

  async answer(answer: Answers): Promise<AnswerResult> {
    return this._withOperationLock(() => this._withChallengeFallback(() => this._answer(answer)));
  }

  private async _answer(answer: Answers): Promise<AnswerResult> {
    if (!this._started) throw new AkinatorError("Game not started. Call start() first.", "INVALID_STATE");
    if (this._won) throw new AkinatorError("A guess was already made. Call continue() or submitWin().", "INVALID_STATE");
    if (this._ko) throw new AkinatorError("Akinator already gave up. Call start() to begin a new game.", "INVALID_STATE");
    if (!Number.isInteger(answer) || answer < Answers.Yes || answer > Answers.ProbablyNot) {
      throw new AkinatorError("Invalid answer. Use an Answers enum value from 0 to 4.", "INVALID_STATE");
    }

    const res = await this._post(this._url + "/answer", {
      step: this._step, progression: this._progression, sid: this._theme,
      cm: this._childMode, answer: answer as number,
      step_last_proposition: this._stepLastProposition, session: this._session,
      ...(this._signature ? { signature: this._signature } : {}),
    });
    this._assertNotChallenged(res, "/answer");
    if (res.statusCode !== 200) throw this._httpError(`HTTP error answering: ${res.statusCode}`, res.statusCode, res.headers);
    const result = this._updateResult(this._parseJson(res.body, "/answer"));
    this._history++;
    return result;
  }

  async back(): Promise<AnswerResult> {
    return this._withOperationLock(() => this._withChallengeFallback(() => this._back()));
  }

  private async _back(): Promise<AnswerResult> {
    if (!this._started) throw new AkinatorError("Game not started.", "INVALID_STATE");
    if (this._history === 0) throw new AkinatorError("Cannot go back further. Already on the first question.", "INVALID_STATE");

    const res = await this._post(this._url + "/cancel_answer", {
      step: this._step, progression: this._progression, sid: this._theme,
      cm: this._childMode, session: this._session,
      ...(this._signature ? { signature: this._signature } : {}),
    });
    this._assertNotChallenged(res, "/cancel_answer");
    if (res.statusCode !== 200) throw this._httpError(`HTTP error going back: ${res.statusCode}`, res.statusCode, res.headers);
    const result = this._updateResult(this._parseJson(res.body, "/cancel_answer"));
    this._history--;
    return result;
  }

  async continue(): Promise<AnswerResult> {
    return this._withOperationLock(() => this._withChallengeFallback(() => this._continue()));
  }

  private async _continue(): Promise<AnswerResult> {
    if (!this._started) throw new AkinatorError("Game not started.", "INVALID_STATE");
    if (this._ko) throw new AkinatorError("Akinator already gave up. Call start() to begin a new game.", "INVALID_STATE");
    if (!this._won) throw new AkinatorError("No guess to continue from. Game is still in progress.", "INVALID_STATE");

    const res = await this._post(this._url + "/exclude", {
      step: this._step, sid: this._theme, cm: this._childMode,
      progression: this._progression, session: this._session,
      ...(this._signature ? { signature: this._signature } : {}),
      forward_answer: 1,
    });
    this._assertNotChallenged(res, "/exclude");
    if (res.statusCode !== 200) throw this._httpError(`HTTP error continuing: ${res.statusCode}`, res.statusCode, res.headers);

    // Parse and validate before changing any local state. A failed response leaves the win intact.
    const data = this._parseJson(res.body, "/exclude");
    return this._updateResult(data);
  }

  async submitWin(): Promise<void> {
    return this._withOperationLock(() => this._withChallengeFallback(() => this._submitWin()));
  }

  private async _submitWin(): Promise<void> {
    if (!this._started) throw new AkinatorError("Game not started.", "INVALID_STATE");
    if (!this._won) throw new AkinatorError("No guess to confirm.", "INVALID_STATE");

    const res = await this._post(this._url + "/choice", {
      sid: this._theme,
      pid: this._idProposition,
      identifiant: this._identifiant,
      pflag_photo: this._flagPhoto,
      charac_name: this._nameProposition,
      charac_desc: this._descriptionProposition,
      session: this._session,
      ...(this._signature ? { signature: this._signature } : {}),
      step: this._step,
    }, { followRedirect: false });

    this._assertNotChallenged(res, "/choice");
    if (res.statusCode !== 200 && res.statusCode !== 302) {
      throw this._httpError(`HTTP error confirming win: ${res.statusCode}`, res.statusCode, res.headers);
    }

    // A 200 here is still not proof of success: /choice is a form POST
    // whose legitimate responses are redirects/pages, so a challenge
    // page served with 200 must not pass as a confirmed win. The
    // blocked request never reached Akinator, so it is safe to retry.
    if (this._isChallengeBody(res.body)) {
      throw new AkinatorError(
        `Akinator served an anti-bot challenge ("Vital API blocked"/Cloudflare) on "/choice" instead of confirming the win. Whether this triggers depends on your IP/network reputation; the default direct transport normally passes. If it keeps happening, retry from a new session, or route through a proxy / pass a ScraperAPI key via the "scraperApiKey" option.`,
        "ANTI_BOT_CHALLENGE",
        { retryable: true, retryAfter: parseRetryAfter(res.headers) }
      );
    }
  }

  private _updateResult(data: AkinatorResponse): AnswerResult {
    this._validateResponse(data);
    this._applySessionData(data);

    if (data.id_proposition) {
      return this._handleWin(data);
    }

    if (data.completion === "KO") {
      return this._handleKo();
    }

    return this._handleQuestion(data);
  }

  private _validateResponse(data: unknown): asserts data is AkinatorResponse {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new AkinatorError("Akinator returned an invalid JSON response.", "INVALID_RESPONSE");
    }

    const response = data as AkinatorResponse;

    // A syntactically valid but empty/wrong-shaped payload (e.g. {})
    // must not mutate state — in particular it must not clear a win
    // that continue() is about to retry. Genuine game responses always
    // carry a question, a proposition, or the KO completion marker.
    const hasShape =
      Boolean(response.id_proposition) ||
      response.completion === "KO" ||
      (typeof response.question === "string" && response.question.length > 0);
    if (!hasShape) {
      throw new AkinatorError("Akinator returned an invalid JSON response.", "INVALID_RESPONSE");
    }
  }

  private _applySessionData(data: AkinatorResponse): void {
    this._session = data.session ?? this._session;
    this._identifiant = data.identifiant ?? this._identifiant;
    this._signature = data.signature ?? this._signature;
    this._stepLastProposition = data.step_last_proposition ?? this._stepLastProposition;

    const step = Number(data.step);
    const progression = Number(data.progression);
    if (Number.isFinite(step)) this._step = step;
    if (Number.isFinite(progression)) this._progression = progression;
    this._akitude = data.akitude ?? this._akitude;
  }

  private _baseResult<W extends boolean, K extends boolean>(
    won: W,
    ko: K
  ): { won: W; ko: K; akitude: string; step: number; progression: number } {
    return {
      won,
      ko,
      akitude: this._akitude,
      step: this._step,
      progression: this._progression,
    };
  }

  private _handleWin(data: AkinatorResponse): WinAnswerResult {
    this._won = true;
    this._ko = false;
    this._idProposition = String(data.id_proposition);
    this._idBaseProposition = String(data.id_base_proposition ?? "");
    this._nameProposition = String(data.name_proposition ?? "");
    this._descriptionProposition = String(data.description_proposition ?? "");
    this._pseudo = String(data.pseudo ?? "");
    this._photo = String(data.photo ?? "");
    this._flagPhoto = Number(data.flag_photo ?? 0);
    return {
      ...this._baseResult(true, false),
      question: this._question,
      answers: this.answers,
      guess: {
        propositionId: Number(this._idProposition),
        basePropositionId: Number(this._idBaseProposition),
        submittedBy: this._pseudo,
        name: this._nameProposition,
        pictureUrl: this._photo,
        description: this._descriptionProposition,
      },
    };
  }

  private _handleKo(): KoAnswerResult {
    this._clearWinResult();
    this._won = false;
    this._ko = true;
    this._question = "";
    return {
      ...this._baseResult(false, true),
      question: "",
      answers: [],
    };
  }

  private _handleQuestion(data: AkinatorResponse): QuestionAnswerResult {
    this._clearWinResult();
    this._won = false;
    this._ko = false;
    this._question = data.question ?? this._question;
    return {
      ...this._baseResult(false, false),
      question: this._question,
      answers: this.answers,
    };
  }

  private _clearWinResult(): void {
    this._idProposition = "";
    this._idBaseProposition = "";
    this._nameProposition = "";
    this._descriptionProposition = "";
    this._photo = "";
    this._pseudo = "";
    this._flagPhoto = 0;
  }
}
