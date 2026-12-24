import { randomBytes } from "node:crypto";
import { Languages, LanguageCode, Themes, Answers, AVAILABLE_THEMES, ANSWER_LABELS, REGIONS } from "./storage.js";
import {
  MOBILE_HEADERS,
  INSTANCES_URL,
  MOBILE_GUESS_THRESHOLD,
  getCachedInstances,
  storeInstances,
  classifyMobileCompletion,
  MOOD_IMAGES,
  moodForScore,
  parseAnswerScores,
  parseInstancesXml,
  parseIdentification,
  parseProposal,
  unescapeHtml,
  type MobileProposal,
} from "./mobile.js";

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

/**
 * Which backend plays the game:
 * - "web": the website protocol (https://<lang>.akinator.com). Some
 *   subdomains (en/ru as of Dec 2026) answer plain HTTP clients with
 *   a Cloudflare managed challenge there.
 * - "mobile": Akinator's mobile JSON API (the app's WS servers),
 *   which is not behind that web challenge.
 * - "auto" (default): web first; if starting on the web is answered
 *   with an anti-bot challenge, fall back to mobile before giving up
 *   (and before the cfSolverUrl solver retry).
 */
export type AkinatorTransport = "web" | "mobile" | "auto";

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
  /** Backend the saved game is played on ("mobile" games carry the fields below). */
  activeTransport?: "web" | "mobile";
  mobileBaseUrl?: string;
  mobileChannel?: string;
  mobileUid?: string;
  mobileElementId?: string;
  mobileExcludedIds?: string[];
  mobileMoodStates?: string[];
  mobileAkitudeHistory?: string[];
  mobileAnswerScores?: number[];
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
  /**
   * Backend selection: "web" (website protocol), "mobile"
   * (Akinator's mobile JSON API), or "auto" (default: web first,
   * mobile fallback when the web start is challenged).
   */
  transport?: AkinatorTransport;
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
  private _transport: AkinatorTransport;
  private _activeTransport?: "web" | "mobile";
  private _mobileBaseUrl = "";
  private _mobileChannel = "";
  private _mobileUid = "";
  private _mobileElementId = "";
  private _mobileExcludedIds = new Set<string>();
  private _mobileUnusable = false;
  private _mobileRestored = false;
  private _moodStates: string[] = [];
  private _akitudeHistory: string[] = [];
  private _answerScores?: number[];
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
  /** Backend the current game runs on; undefined before the first successful start(). */
  get activeTransport(): "web" | "mobile" | undefined { return this._activeTransport; }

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
    this._transport = options.transport ?? "auto";
    if (!["web", "mobile", "auto"].includes(this._transport)) {
      throw new AkinatorError(
        `Invalid transport "${String(options.transport)}". Expected "web", "mobile" or "auto".`,
        "INVALID_OPTIONS"
      );
    }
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
      ...(this._activeTransport ? { activeTransport: this._activeTransport } : {}),
      ...(this._activeTransport === "mobile"
        ? {
            mobileBaseUrl: this._mobileBaseUrl,
            mobileChannel: this._mobileChannel,
            mobileUid: this._mobileUid,
            mobileElementId: this._mobileElementId,
            mobileExcludedIds: [...this._mobileExcludedIds],
            ...(this._moodStates.length ? { mobileMoodStates: [...this._moodStates] } : {}),
            ...(this._akitudeHistory.length ? { mobileAkitudeHistory: [...this._akitudeHistory] } : {}),
            ...(this._answerScores ? { mobileAnswerScores: [...this._answerScores] } : {}),
          }
        : {}),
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

    // Restore the backend a saved mobile game was started on; without
    // this, answer()/back()/etc. would talk to the wrong servers.
    if (raw.activeTransport === "mobile" || asString(raw.mobileBaseUrl)) {
      client._activeTransport = "mobile";
      client._mobileBaseUrl = asString(raw.mobileBaseUrl);
      client._mobileChannel = asString(raw.mobileChannel);
      client._mobileUid = asString(raw.mobileUid);
      client._mobileElementId = asString(raw.mobileElementId);
      client._mobileExcludedIds = new Set(
        Array.isArray(raw.mobileExcludedIds)
          ? raw.mobileExcludedIds.filter((v: unknown) => typeof v === "string" && v)
          : []
      );
      client._moodStates = Array.isArray(raw.mobileMoodStates)
        ? raw.mobileMoodStates.filter((v: unknown) => typeof v === "string" && v)
        : [];
      client._akitudeHistory = Array.isArray(raw.mobileAkitudeHistory)
        ? raw.mobileAkitudeHistory.filter((v: unknown) => typeof v === "string" && v)
        : [];
      client._answerScores =
        Array.isArray(raw.mobileAnswerScores) &&
        raw.mobileAnswerScores.length === 5 &&
        raw.mobileAnswerScores.every((v: unknown) => Number.isFinite(Number(v)))
          ? raw.mobileAnswerScores.map((v: unknown) => Number(v))
          : undefined;
      client._mobileRestored = true;
    } else if (raw.activeTransport === "web") {
      client._activeTransport = "web";
    }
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

  // Single-attempt GET. Mobile mutating calls (answer/choice/exclusion
  // are GETs on that API) must use this: retrying after a drop could
  // apply the same answer twice, exactly like web POSTs.
  private async _getOnce(
    url: string,
    extraHeaders?: Record<string, string>
  ): Promise<{ statusCode: number; body: unknown; headers: any }> {
    if (this._scraperApiKey) {
      await this._beforeRequest?.({ method: "GET", url });
      const res = await this._scraperApiCall("GET", url);
      this._captureCookies(res.headers, res.body);
      return res;
    }
    await this._init();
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
        ...(extraHeaders ?? {}),
      },
      context: { useHeaderGenerator: false },
      ...(this._proxy ? { proxyUrl: this._proxy } : {}),
    });
    this._captureCookies(res.headers, res.body);
    return res;
  }

  private async _get(
    url: string,
    extraHeaders?: Record<string, string>
  ): Promise<{ statusCode: number; body: unknown; headers: any }> {
    return this._requestWithRetry(() => this._getOnce(url, extraHeaders));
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
      `Akinator served an anti-bot challenge ("Vital API blocked"/Cloudflare) on "${endpoint}" instead of the game page. Whether this triggers depends on your IP/network reputation and language subdomain (en/ru are challenged more often); the default direct transport normally passes on the others. If it keeps happening, try another language subdomain, retry from a new session, route through a proxy / pass a ScraperAPI key via the "scraperApiKey" option, supply a browser-harvested cf_clearance cookie via the "cookies" option together with that browser's exact "ua", or play over the mobile API with { transport: "mobile" }.`,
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
    this._activeTransport = undefined;
    this._mobileBaseUrl = "";
    this._mobileChannel = "";
    this._mobileUid = "";
    this._mobileElementId = "";
    this._mobileExcludedIds = new Set<string>();
    this._mobileUnusable = false;
    this._mobileRestored = false;
    this._moodStates = [];
    this._akitudeHistory = [];
    this._answerScores = undefined;
  }

  // ---- mobile transport -------------------------------------------------
  // Akinator's mobile JSON API on WS servers (srvXX.akinator.com),
  // discovered via the instances directory. Not behind the web
  // host's Cloudflare managed challenge, so en/ru work over plain
  // HTTP there. Mutating calls are GETs on this API and are issued
  // exactly once (see _getOnce): a drop after the server applied the
  // change is ambiguous, so the game is marked unusable instead of
  // blindly retrying.

  private _assertMobileUsable(): void {
    if (this._mobileUnusable) {
      throw new AkinatorError(
        "A previous mobile request had an uncertain outcome and the game state can no longer be trusted. Call start() to begin a new game.",
        "INVALID_STATE"
      );
    }
  }

  private _mobileStateParams(extra: Record<string, string> = {}): Record<string, string> {
    return {
      base: "0",
      channel: this._mobileChannel || "0",
      session: this._session,
      signature: this._signature,
      ...extra,
    };
  }

  private async _mobileRequest(
    path: string,
    params: Record<string, string>,
    options: { mutating: boolean }
  ): Promise<any> {
    const query = new URLSearchParams(params).toString();
    const url = `${this._mobileBaseUrl}/${path}?${query}`;
    let res: { statusCode: number; body: unknown; headers: any };
    try {
      res = await this._getOnce(url, MOBILE_HEADERS);
    } catch (error) {
      if (options.mutating) {
        this._mobileUnusable = true;
        throw new AkinatorError(
          `Mobile "${path}" request may have been applied, but its outcome is unknown. Call start() to begin a new game.`,
          "INVALID_STATE",
          { cause: error }
        );
      }
      throw this._asNetworkError(error, true);
    }
    if (res.statusCode !== 200) {
      if (options.mutating) this._mobileUnusable = true;
      throw this._httpError(`HTTP error calling mobile "${path}": ${res.statusCode}`, res.statusCode, res.headers);
    }
    let data: unknown;
    try {
      data = JSON.parse(String(res.body ?? ""));
    } catch (error) {
      if (options.mutating) this._mobileUnusable = true;
      throw new AkinatorError(`Akinator mobile API returned invalid JSON on "${path}".`, "INVALID_RESPONSE", {
        cause: error,
      });
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      if (options.mutating) this._mobileUnusable = true;
      throw new AkinatorError(`Akinator mobile API returned an invalid response on "${path}".`, "INVALID_RESPONSE");
    }
    return data;
  }

  private _mobileTimeoutError(path: string): AkinatorError {
    this._mobileUnusable = true;
    return new AkinatorError(
      `The mobile session timed out on "${path}". Call start() to begin a new game.`,
      "INVALID_STATE"
    );
  }

  private async _resolveMobileServers(): Promise<string[]> {
    const key = `${this._language}|${this._theme}`;
    const cached = getCachedInstances();
    if (cached) return cached.get(key) ?? [];
    const res = await this._get(INSTANCES_URL, MOBILE_HEADERS);
    if (res.statusCode !== 200) {
      throw this._httpError(`HTTP error loading the mobile server directory: ${res.statusCode}`, res.statusCode, res.headers);
    }
    const map = parseInstancesXml(String(res.body ?? ""));
    if (map.size === 0) {
      throw new AkinatorError("Akinator's mobile server directory was empty or unparseable.", "INVALID_RESPONSE");
    }
    storeInstances(map);
    return map.get(key) ?? [];
  }

  private _advanceMobileAkitude(answerIndex: number): void {
    if (!this._answerScores || this._answerScores[answerIndex] === undefined) return;
    if (this._moodStates.length === 0) this._moodStates = ["serein+"];
    if (this._akitudeHistory.length === 0) this._akitudeHistory = ["defi"];
    const score = this._answerScores[answerIndex];
    const previous = this._moodStates[this._moodStates.length - 1];
    const target = moodForScore(score, this._step);
    let image = MOOD_IMAGES[`${previous}:${target}`] ?? "serein_2";
    if (score - this._progression >= 10 && previous === "inquiet-" && target === "inquiet-") {
      image = "inquiet";
    }
    if (image === this._akitudeHistory[this._akitudeHistory.length - 1]) {
      if (image === "serein_1") image = "serein_2";
      else if (image === "serein_2") image = "serein_1";
    }
    this._moodStates.push(target);
    this._akitudeHistory.push(image);
    this._akitude = `${image}.png`;
  }

  private _restoreMobileAkitude(): void {
    if (this._moodStates.length > 1) this._moodStates.pop();
    if (this._akitudeHistory.length > 1) this._akitudeHistory.pop();
    if (this._akitudeHistory.length > 0) {
      this._akitude = `${this._akitudeHistory[this._akitudeHistory.length - 1]}.png`;
    }
  }

  private _showProposalAkitude(): void {
    const mood = this._moodStates[this._moodStates.length - 1] ?? "";
    this._akitude = mood.startsWith("inquiet") ? "espoir_anxieux.png" : "confiant.png";
  }

  private _applyMobileQuestion(
    parameters: any,
    transition?: { answerIndex?: number; goingBack?: boolean }
  ): void {
    if (!parameters || typeof parameters !== "object" || typeof parameters.question !== "string") {
      throw new AkinatorError("Akinator mobile response is missing a question.", "INVALID_RESPONSE");
    }
    const step = Number(parameters.step);
    const progression = Number(parameters.progression);
    if (!Number.isFinite(step) || !Number.isFinite(progression)) {
      throw new AkinatorError("Akinator mobile response included an invalid step/progression.", "INVALID_RESPONSE");
    }
    // Mood transitions use the *previous* response's scores and the
    // step/progression before this response replaces them.
    if (transition?.goingBack) {
      this._restoreMobileAkitude();
    } else if (transition?.answerIndex !== undefined) {
      this._advanceMobileAkitude(transition.answerIndex);
    }
    const ident = parseIdentification(parameters.identification);
    if (ident) {
      this._session = ident.session;
      this._signature = ident.signature;
      this._mobileChannel = ident.channel;
    }
    this._question = unescapeHtml(parameters.question);
    this._step = step;
    this._progression = progression;
    this._clearWinResult();
    this._won = false;
    this._ko = false;
    this._mobileElementId = "";
    const scores = parseAnswerScores(parameters.trouvitudes_reponses);
    if (scores) {
      this._answerScores = scores;
    } else if (transition?.answerIndex !== undefined || transition?.goingBack) {
      this._answerScores = undefined;
    }
  }

  private _applyMobileProposal(proposal: MobileProposal): "win" | "ko" {
    if (proposal.blocked) {
      this._showProposalAkitude();
      this._clearWinResult();
      this._won = false;
      this._ko = true;
      this._question = "";
      this._mobileElementId = "";
      return "ko";
    }
    this._idProposition = proposal.id;
    this._idBaseProposition = proposal.baseId;
    this._nameProposition = proposal.name;
    this._descriptionProposition = proposal.description;
    this._photo = proposal.photo;
    this._pseudo = proposal.pseudo;
    this._flagPhoto = proposal.flagPhoto;
    this._mobileElementId = proposal.id;
    this._stepLastProposition = String(this._step);
    this._showProposalAkitude();
    this._won = true;
    this._ko = false;
    return "win";
  }

  private _mobileWinResult(): WinAnswerResult {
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

  private _mobileQuestionResult(): QuestionAnswerResult {
    return {
      ...this._baseResult(false, false),
      question: this._question,
      answers: this.answers,
    };
  }

  private async _probeMobileGuess(): Promise<"win" | "ko" | "none"> {
    try {
      const data = await this._mobileRequest(
        "list",
        this._mobileStateParams({
          step: String(this._step),
          size: "10",
          max_pic_width: "768",
          max_pic_height: "1365",
          mode_question: "0",
        }),
        { mutating: false }
      );
      if (classifyMobileCompletion(data) !== "ok") return "none";
      const rawElements = (data.parameters as any)?.elements;
      const elements = Array.isArray(rawElements)
        ? rawElements
        : rawElements && typeof rawElements === "object"
          ? [rawElements]
          : [];
      let firstBlocked: MobileProposal | undefined;
      for (const entry of elements) {
        const proposal = parseProposal(
          entry && typeof entry === "object" && "element" in entry ? entry.element : entry
        );
        if (!proposal || this._mobileExcludedIds.has(proposal.id)) continue;
        // A blocked (child-mode-hidden) candidate must not shadow a
        // valid one later in the list; only if every candidate is
        // blocked does the game end as KO.
        if (proposal.blocked) {
          firstBlocked ??= proposal;
          continue;
        }
        return this._applyMobileProposal(proposal);
      }
      if (firstBlocked) return this._applyMobileProposal(firstBlocked);
      return "none";
    } catch {
      return "none";
    }
  }

  // A restored session is pinned to the WS server that created it
  // (sessions do not migrate between servers). If that server is no
  // longer listed in the directory, fail cleanly *before* sending a
  // mutating request instead of discovering it via a dead host.
  private async _refreshMobileServerIfStale(): Promise<void> {
    if (!this._mobileRestored) return;
    this._mobileRestored = false;
    try {
      const urls = await this._resolveMobileServers();
      if (urls.length > 0 && !urls.includes(this._mobileBaseUrl)) {
        throw new AkinatorError(
          "The mobile server that hosted this saved game is no longer available. Call start() to begin a new game.",
          "INVALID_STATE"
        );
      }
    } catch (error) {
      if (error instanceof AkinatorError && error.code === "INVALID_STATE") throw error;
      // Directory unreachable: proceed with the stored server.
    }
  }

  private async _startMobile(): Promise<AnswerResult> {
    this._clearGameState();
    this._url = `https://${this._language}.akinator.com`;
    const urls = await this._resolveMobileServers();
    if (urls.length === 0) {
      throw new AkinatorError(
        `The mobile transport is not available for language "${this._language}" theme "${Themes[this._theme]}".`,
        "INVALID_OPTIONS"
      );
    }
    let lastError: unknown;
    for (const base of urls) {
      const uid = randomBytes(8).toString("hex");
      const params: Record<string, string> = {
        base: "0",
        partner: "410",
        premium: "0",
        player: "Android-Phone",
        uid,
        do_geoloc: "1",
        prio: "0",
        constraint: "ETAT<>'AV'",
        channel: "0",
        only_minibase: "0",
        ...(this._childMode ? { question_filter: "cat=1" } : {}),
      };
      this._mobileBaseUrl = base;
      this._mobileChannel = "0";
      let data: any;
      try {
        data = await this._mobileRequest("new_session", params, { mutating: false });
      } catch (error) {
        lastError = error;
        const code = error instanceof AkinatorError ? error.code : undefined;
        const status = error instanceof AkinatorError ? error.statusCode : undefined;
        if (code === "NETWORK_ERROR" || (code === "HTTP_ERROR" && (status ?? 0) >= 500)) continue;
        throw error;
      }
      const completion = classifyMobileCompletion(data);
      if (completion === "timeout") {
        throw new AkinatorError("The mobile session timed out while starting. Try start() again.", "INVALID_STATE");
      }
      if (completion === "retryable-start") {
        lastError = new AkinatorError(
          `Akinator rejected the mobile start request: ${String(data.completion ?? "")}`,
          "INVALID_RESPONSE"
        );
        continue;
      }
      if (completion !== "ok") {
        throw new AkinatorError(
          `Akinator rejected the mobile start request: ${String(data.completion ?? "empty completion")}`,
          "INVALID_RESPONSE"
        );
      }
      const parameters = data.parameters;
      const ident = parseIdentification(parameters?.identification);
      const info = parameters?.step_information;
      if (!ident || !info || typeof info.question !== "string") {
        throw new AkinatorError("Akinator mobile start response is incomplete.", "INVALID_RESPONSE");
      }
      const step = Number(info.step);
      const progression = Number(info.progression);
      if (!Number.isFinite(step) || !Number.isFinite(progression)) {
        throw new AkinatorError("Akinator mobile start response included an invalid step/progression.", "INVALID_RESPONSE");
      }
      this._session = ident.session;
      this._signature = ident.signature;
      this._mobileChannel = ident.channel;
      this._mobileUid = uid;
      this._identifiant = uid;
      this._question = unescapeHtml(info.question);
      this._step = step;
      this._progression = progression;
      this._akitude = "defi.png";
      this._moodStates = ["serein+"];
      this._akitudeHistory = ["defi"];
      this._answerScores = parseAnswerScores(info.trouvitudes_reponses);
      this._started = true;
      this._activeTransport = "mobile";
      return this._mobileQuestionResult();
    }
    throw lastError instanceof AkinatorError
      ? lastError
      : new AkinatorError("Could not start a mobile Akinator game on any server.", "NETWORK_ERROR", {
          retryable: true,
          cause: lastError,
        });
  }

  private async _answerMobile(answer: Answers): Promise<AnswerResult> {
    this._assertMobileUsable();
    await this._refreshMobileServerIfStale();
    const data = await this._mobileRequest(
      "answer",
      this._mobileStateParams({ step: String(this._step), answer: String(answer) }),
      { mutating: true }
    );
    const completion = classifyMobileCompletion(data);
    if (completion === "timeout") throw this._mobileTimeoutError("answer");
    if (completion === "soundlike") {
      this._history++;
      return this._handleKo();
    }
    if (completion !== "ok") {
      this._mobileUnusable = true;
      throw new AkinatorError(
        `Akinator rejected the mobile answer request: ${String(data.completion ?? "empty completion")}`,
        "INVALID_RESPONSE"
      );
    }
    try {
      this._applyMobileQuestion(data.parameters, { answerIndex: answer });
    } catch (error) {
      this._mobileUnusable = true;
      throw new AkinatorError(
        "The mobile answer may have been applied, but the next question was unusable. Call start() to begin a new game.",
        "INVALID_STATE",
        { cause: error }
      );
    }
    this._history++;
    if (this._progression >= MOBILE_GUESS_THRESHOLD) {
      const outcome = await this._probeMobileGuess();
      if (outcome === "win") return this._mobileWinResult();
      if (outcome === "ko") return this._handleKo();
    }
    return this._mobileQuestionResult();
  }

  private async _backMobile(): Promise<AnswerResult> {
    this._assertMobileUsable();
    await this._refreshMobileServerIfStale();
    const data = await this._mobileRequest(
      "cancel_answer",
      this._mobileStateParams({ step: String(this._step) }),
      { mutating: true }
    );
    const completion = classifyMobileCompletion(data);
    if (completion === "timeout") throw this._mobileTimeoutError("cancel_answer");
    if (completion === "soundlike") return this._handleKo();
    if (completion !== "ok") {
      this._mobileUnusable = true;
      throw new AkinatorError(
        `Akinator rejected the mobile cancel_answer request: ${String(data.completion ?? "empty completion")}`,
        "INVALID_RESPONSE"
      );
    }
    try {
      this._applyMobileQuestion(data.parameters, { goingBack: true });
    } catch (error) {
      this._mobileUnusable = true;
      throw new AkinatorError(
        "Going back may have succeeded, but the previous question was unusable. Call start() to begin a new game.",
        "INVALID_STATE",
        { cause: error }
      );
    }
    this._history--;
    return this._mobileQuestionResult();
  }

  private async _continueMobile(): Promise<AnswerResult> {
    this._assertMobileUsable();
    await this._refreshMobileServerIfStale();
    const element = this._mobileElementId || this._idProposition;
    if (!element) {
      throw new AkinatorError("No proposed character to exclude.", "INVALID_STATE");
    }
    const data = await this._mobileRequest(
      "exclusion",
      this._mobileStateParams({ step: String(this._step), element }),
      { mutating: true }
    );
    let completion = classifyMobileCompletion(data);
    if (completion === "timeout") throw this._mobileTimeoutError("exclusion");
    if (completion !== "ok") {
      this._mobileUnusable = true;
      throw new AkinatorError(
        "Akinator did not accept the rejected proposal; the game state is unknown. Call start() to begin a new game.",
        "INVALID_STATE"
      );
    }
    this._mobileExcludedIds.add(element);
    let continuation: any;
    try {
      continuation = await this._mobileRequest(
        "answer",
        this._mobileStateParams({ step: "-1", answer: "-1" }),
        { mutating: false }
      );
    } catch (error) {
      this._mobileUnusable = true;
      throw new AkinatorError(
        "The proposal was rejected, but the next question could not be read. Call start() to begin a new game.",
        "INVALID_STATE",
        { cause: error }
      );
    }
    completion = classifyMobileCompletion(continuation);
    if (completion === "timeout") throw this._mobileTimeoutError("answer");
    if (completion === "soundlike") return this._handleKo();
    if (completion !== "ok") {
      this._mobileUnusable = true;
      throw new AkinatorError(
        "The proposal was rejected, but the continuation response was rejected too. Call start() to begin a new game.",
        "INVALID_STATE"
      );
    }
    try {
      this._applyMobileQuestion(continuation.parameters);
    } catch (error) {
      this._mobileUnusable = true;
      throw new AkinatorError(
        "The proposal was rejected, but the next question was unusable. Call start() to begin a new game.",
        "INVALID_STATE",
        { cause: error }
      );
    }
    // Mirror the web flow, where /exclude can answer with a fresh
    // proposition directly: if the server is already confident,
    // probe for the next guess instead of asking a filler question.
    if (this._progression >= MOBILE_GUESS_THRESHOLD) {
      const outcome = await this._probeMobileGuess();
      if (outcome === "win") return this._mobileWinResult();
      if (outcome === "ko") return this._handleKo();
    }
    return this._mobileQuestionResult();
  }

  private async _submitWinMobile(): Promise<void> {
    this._assertMobileUsable();
    await this._refreshMobileServerIfStale();
    const element = this._mobileElementId || this._idProposition;
    if (!element) {
      throw new AkinatorError("No proposed character to confirm.", "INVALID_STATE");
    }
    const data = await this._mobileRequest(
      "choice",
      this._mobileStateParams({ step: String(this._step), element, jackpot: "0" }),
      { mutating: true }
    );
    const completion = classifyMobileCompletion(data);
    if (completion === "timeout") throw this._mobileTimeoutError("choice");
    if (completion !== "ok") {
      this._mobileUnusable = true;
      throw new AkinatorError(
        `Akinator rejected the mobile choice request: ${String(data.completion ?? "empty completion")}`,
        "INVALID_RESPONSE"
      );
    }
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
    if (this._transport === "mobile") {
      return this._startMobile();
    }
    if (this._transport === "auto") {
      try {
        return await this._startWeb();
      } catch (error) {
        if (!(error instanceof AkinatorError) || error.code !== "ANTI_BOT_CHALLENGE") throw error;
        try {
          return await this._startMobile();
        } catch (mobileError) {
          // Keep the challenge error so the cfSolverUrl fallback
          // around _start() can still solve and retry on the web.
          (error as { cause?: unknown }).cause = mobileError;
          throw error;
        }
      }
    }
    return this._startWeb();
  }

  private async _startWeb(): Promise<AnswerResult> {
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
    this._activeTransport = "web";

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
    if (this._activeTransport === "mobile") return this._answerMobile(answer);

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
    if (this._activeTransport === "mobile") return this._backMobile();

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
    if (this._activeTransport === "mobile") return this._continueMobile();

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
    if (this._activeTransport === "mobile") return this._submitWinMobile();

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
