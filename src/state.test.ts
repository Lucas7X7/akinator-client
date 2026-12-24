import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockGotScraping = vi.fn();
vi.mock("got-scraping", () => ({
  gotScraping: (...args: unknown[]) => mockGotScraping(...args),
}));

import { AkinatorClient, AkinatorError, Answers, Languages } from "./index.js";

const GAME_HTML = `
<input type="hidden" name="session" value="session-1">
<input type="hidden" name="signature" value="signature-1">
<input type="hidden" name="identifiant" value="ident-1">
<p id="question-label">First question?</p>
<script>localStorage.setItem('step', '1'); localStorage.setItem('progression', '0');</script>
`;

const response = (body: unknown, statusCode = 200, headers: Record<string, unknown> = {}) => ({
  statusCode,
  body: typeof body === "string" ? body : JSON.stringify(body),
  headers,
});

async function startClient(options: ConstructorParameters<typeof AkinatorClient>[0] = {}) {
  mockGotScraping.mockResolvedValueOnce(response("", 200, {
    "set-cookie": ["SERVERID=server-1; Path=/; HttpOnly"],
  }));
  mockGotScraping.mockResolvedValueOnce(response(GAME_HTML));
  const client = new AkinatorClient({ language: Languages.English, ...options });
  await client.start();
  return client;
}

describe("session state and recovery", () => {
  beforeEach(() => mockGotScraping.mockReset());
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("persists cookies, ScraperAPI session number and back history", async () => {
    const client = await startClient({ scraperApiSession: 123456 });
    mockGotScraping.mockResolvedValueOnce(response({
      step: 2, progression: 12, question: "Second question?", completion: "OK",
    }));
    await client.answer(Answers.Yes);

    const serialized = JSON.parse(JSON.stringify(client.toJSON()));
    expect(serialized.cookies).toEqual({ SERVERID: "server-1" });
    expect(serialized.scraperApiSession).toBe(123456);
    expect(serialized.history).toBe(1);

    const restored = AkinatorClient.fromJSON(serialized, { scraperApiKey: "restore-secret" });
    expect(restored.toJSON()).toEqual(serialized);
    expect(JSON.stringify(serialized)).not.toContain("restore-secret");

    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      step: 3, progression: 0, question: "First question?",
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }));
    vi.stubGlobal("fetch", fetchMock);

    await restored.back();
    expect(restored.toJSON().history).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [requestUrl, requestOptions] = fetchMock.mock.calls[0] as [string | URL, RequestInit];
    const scraperUrl = new URL(requestUrl);
    expect(scraperUrl.searchParams.get("api_key")).toBe("restore-secret");
    expect(scraperUrl.searchParams.get("session_number")).toBe("123456");
    expect(requestOptions.headers).toMatchObject({ cookie: "SERVERID=server-1" });
  });

  it("does not change the won state when /exclude fails", async () => {
    const client = await startClient();
    mockGotScraping.mockResolvedValueOnce(response({
      id_proposition: "42", name_proposition: "Test character", step: 3,
    }));
    await client.answer(Answers.Yes);
    expect(client.won).toBe(true);

    mockGotScraping.mockResolvedValueOnce(response("temporary error", 503));
    await expect(client.continue()).rejects.toThrow("HTTP error continuing: 503");
    expect(client.won).toBe(true);

    mockGotScraping.mockResolvedValueOnce(response("<html>invalid response</html>"));
    await expect(client.continue()).rejects.toThrow("HTML instead of JSON");
    expect(client.won).toBe(true);

    mockGotScraping.mockResolvedValueOnce(response({
      step: 4, progression: 55, question: "Next question?", completion: "OK",
    }));
    const result = await client.continue();
    expect(result.question).toBe("Next question?");
    expect(client.won).toBe(false);
    expect(client.ko).toBe(false);
  });

  it("prevents back() before any successful answer", async () => {
    const client = await startClient();
    const callsBefore = mockGotScraping.mock.calls.length;
    await expect(client.back()).rejects.toThrow("first question");
    expect(mockGotScraping).toHaveBeenCalledTimes(callsBefore);
  });

  it("tracks back history independently from the server's increasing step", async () => {
    const client = await startClient();
    mockGotScraping.mockResolvedValueOnce(response({ step: 2, progression: 10, question: "Q2?" }));
    await client.answer(Answers.Yes);
    mockGotScraping.mockResolvedValueOnce(response({ step: 3, progression: 20, question: "Q3?" }));
    await client.answer(Answers.No);

    mockGotScraping.mockResolvedValueOnce(response({ step: 4, progression: 10, question: "Q2?" }));
    await client.back();
    expect(client.step).toBe(4);
    mockGotScraping.mockResolvedValueOnce(response({ step: 5, progression: 0, question: "First question?" }));
    await client.back();
    expect(client.step).toBe(5);
    await expect(client.back()).rejects.toThrow("first question");
  });

  it("clears KO and stale win data when starting a new game", async () => {
    const client = await startClient();
    mockGotScraping.mockResolvedValueOnce(response({ completion: "KO", step: 2, progression: 100 }));
    const ko = await client.answer(Answers.Yes);
    expect(ko.ko).toBe(true);
    expect(client.ko).toBe(true);
    await expect(client.continue()).rejects.toThrow("gave up");

    mockGotScraping.mockResolvedValueOnce(response("", 200));
    mockGotScraping.mockResolvedValueOnce(response(GAME_HTML));
    const fresh = await client.start();
    expect(fresh.ko).toBe(false);
    expect(client.ko).toBe(false);
    expect(client.won).toBe(false);
    expect(client.question).toBe("First question?");
  });

  it("keeps ScraperAPI headers enabled from the first request and forwards cookies", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("", {
        status: 200,
        headers: { "set-cookie": "SCRAPER_SESSION=abc; Path=/; HttpOnly" },
      }))
      .mockResolvedValueOnce(new Response(GAME_HTML, { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        step: 2, progression: 15, question: "Second question?",
      }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const client = new AkinatorClient({
      language: Languages.English,
      scraperApiKey: "test-key",
      scraperApiSession: 7654321,
    });
    await client.start();
    await client.answer(Answers.Yes);

    const firstUrl = new URL(fetchMock.mock.calls[0][0] as string);
    expect(firstUrl.searchParams.get("keep_headers")).toBe("true");
    expect(fetchMock.mock.calls[1][1].headers.cookie).toBe("SCRAPER_SESSION=abc");
    expect(new URL(fetchMock.mock.calls[2][0] as string).searchParams.get("session_number")).toBe("7654321");
  });

  it("does not retry state-changing POST requests", async () => {
    const client = await startClient({ retries: 4 });
    mockGotScraping.mockRejectedValueOnce(new Error("socket closed"));
    const before = mockGotScraping.mock.calls.length;
    await expect(client.answer(Answers.Yes)).rejects.toThrow("socket closed");
    expect(mockGotScraping.mock.calls.length - before).toBe(1);
  });

  it("starts and continues without a signature and without any paid transport", async () => {
    const htmlWithoutSignature =
      '<input type="hidden" name="session" value="session-1">' +
      '<p id="question-label">First question?</p>';
    mockGotScraping.mockResolvedValueOnce(response(""));
    mockGotScraping.mockResolvedValueOnce(response(htmlWithoutSignature));

    const client = new AkinatorClient({ language: Languages.English });
    await client.start();
    expect(client.toJSON().signature).toBeUndefined();

    mockGotScraping.mockResolvedValueOnce(response({
      id_proposition: "42", name_proposition: "Test character", step: 3, progression: 99,
    }));
    await client.answer(Answers.Yes);
    expect(client.won).toBe(true);

    mockGotScraping.mockResolvedValueOnce(response({
      step: 5, progression: 40, question: "Next question?", completion: "OK",
    }));
    const result = await client.continue();
    expect(result.question).toBe("Next question?");

    const calls = mockGotScraping.mock.calls;
    const [excludeOpts] = calls[calls.length - 1] as [Record<string, any>];
    expect(excludeOpts.url).toContain("/exclude");
    expect(excludeOpts.body).toContain("forward_answer=1");
    expect(excludeOpts.body).not.toContain("signature=");
    expect(excludeOpts.proxyUrl).toBeUndefined();
  });

  it("keeps the win intact when /exclude returns an empty JSON object", async () => {
    const client = await startClient();
    mockGotScraping.mockResolvedValueOnce(response({
      id_proposition: "42", name_proposition: "Test character", step: 3,
    }));
    await client.answer(Answers.Yes);
    expect(client.won).toBe(true);

    mockGotScraping.mockResolvedValueOnce(response({}));
    await expect(client.continue()).rejects.toThrow(/invalid JSON/);
    expect(client.won).toBe(true);

    mockGotScraping.mockResolvedValueOnce(response({
      step: 4, progression: 55, question: "Next question?", completion: "OK",
    }));
    const result = await client.continue();
    expect(result.question).toBe("Next question?");
    expect(client.won).toBe(false);
  });

  it("restores sessions safely: URL derived from language, explicit options win", async () => {
    const client = await startClient({ scraperApiSession: 123456 });
    const serialized = JSON.parse(JSON.stringify(client.toJSON()));

    // A crafted payload must not be able to redirect requests elsewhere.
    const tampered = { ...serialized, url: "http://169.254.169.254/latest/meta-data" };
    const restored = AkinatorClient.fromJSON(tampered);
    expect(restored.toJSON().url).toBe("https://en.akinator.com");

    // Explicit options override values stored in the session.
    const overridden = AkinatorClient.fromJSON(serialized, {
      ua: "custom-ua",
      scraperApiSession: 999,
    });
    expect(overridden.toJSON().userAgent).toBe("custom-ua");
    expect(overridden.toJSON().scraperApiSession).toBe(999);

    expect(() => AkinatorClient.fromJSON(null as any)).toThrow(/Invalid session data/);
    expect(() =>
      AkinatorClient.fromJSON({ ...serialized, language: "xx" } as any)
    ).toThrow(/unsupported language/);
  });

  it("rejects future session format versions but accepts legacy saves", async () => {
    const client = await startClient();
    const serialized = JSON.parse(JSON.stringify(client.toJSON()));
    expect(serialized.version).toBe(1);

    expect(() =>
      AkinatorClient.fromJSON({ ...serialized, version: 2 })
    ).toThrow(/unsupported version/);

    const legacy = { ...serialized };
    delete legacy.version;
    expect(AkinatorClient.fromJSON(legacy).question).toBe(client.question);
  });

  it("passes the configured timeout to every request and validates options", async () => {
    const client = await startClient({ timeout: 1234 });
    for (const [opts] of mockGotScraping.mock.calls) {
      const options = opts as Record<string, any>;
      expect(options.timeout).toEqual({ request: 1234 });
    }
    expect(() => new AkinatorClient({ timeout: 0 })).toThrow(/timeout/);
    expect(() => new AkinatorClient({ timeout: -5 })).toThrow(/timeout/);
    expect(() => new AkinatorClient({ theme: 99 as any })).toThrow(/Invalid theme/);
  });

  it("rejects a second operation while one is already in flight", async () => {
    const client = await startClient();
    mockGotScraping.mockImplementationOnce(
      () =>
        new Promise((resolve) =>
          setTimeout(
            () => resolve(response({ step: 2, progression: 10, question: "Q2?" })),
            30
          )
        )
    );

    const first = client.answer(Answers.Yes);
    await expect(client.answer(Answers.No)).rejects.toThrow(/already in progress/);
    const result = await first;
    expect(result.question).toBe("Q2?");

    // The lock is released after the operation settles.
    mockGotScraping.mockResolvedValueOnce(response({ step: 1, progression: 0, question: "Q1?" }));
    await expect(client.back()).resolves.toMatchObject({ question: "Q1?" });
  });

  it("exposes typed errors with codes for HTTP and challenge failures", async () => {
    const client = await startClient();
    mockGotScraping.mockResolvedValueOnce(response("server error", 503));
    const httpErr = await client.answer(Answers.Yes).catch((e) => e);
    expect(httpErr).toBeInstanceOf(AkinatorError);
    expect(httpErr).toMatchObject({ code: "HTTP_ERROR", statusCode: 503, retryable: true });

    mockGotScraping.mockResolvedValueOnce(response({
      id_proposition: "42", name_proposition: "Test character", step: 3,
    }));
    await client.answer(Answers.Yes);
    mockGotScraping.mockResolvedValueOnce(
      response('<html><script src="/cdn-cgi/challenge-platform/x.js"></script>Vml0YWwgQVBJIGJsb2NrZWQ=</html>')
    );
    await expect(client.continue()).rejects.toMatchObject({
      code: "ANTI_BOT_CHALLENGE",
      retryable: true,
    });
    expect(client.won).toBe(true);
  });

  it("exposes retryAfter seconds parsed from the Retry-After header", async () => {
    const client = await startClient();

    mockGotScraping.mockResolvedValueOnce(response("rate limited", 429, { "retry-after": "2" }));
    const limited = await client.answer(Answers.Yes).catch((e) => e);
    expect(limited).toMatchObject({ code: "HTTP_ERROR", statusCode: 429, retryable: true, retryAfter: 2 });

    const date = new Date(Date.now() + 3000).toUTCString();
    mockGotScraping.mockResolvedValueOnce(response("server error", 503, { "retry-after": date }));
    const dated = await client.answer(Answers.Yes).catch((e) => e);
    expect(dated.retryAfter).toBeLessThanOrEqual(3);
    expect(dated.retryAfter).toBeGreaterThanOrEqual(1);

    mockGotScraping.mockResolvedValueOnce(response("server error", 503));
    const plain = await client.answer(Answers.Yes).catch((e) => e);
    expect(plain.retryAfter).toBeUndefined();
  });

  it("does not let a challenge response poison the cookie jar, and the retry still works", async () => {
    const client = await startClient(); // jar: SERVERID=server-1
    mockGotScraping.mockResolvedValueOnce(response({
      id_proposition: "42", name_proposition: "Test character", step: 3,
    }));
    await client.answer(Answers.Yes);
    expect(client.won).toBe(true);

    mockGotScraping.mockResolvedValueOnce(
      response(
        '<html><script src="/cdn-cgi/challenge-platform/x.js"></script>Vml0YWwgQVBJIGJsb2NrZWQ=</html>',
        200,
        { "set-cookie": ["__cf_bm=bad-cookie; Path=/; HttpOnly", "SERVERID=hijacked; Path=/"] }
      )
    );
    await expect(client.continue()).rejects.toMatchObject({
      code: "ANTI_BOT_CHALLENGE",
      retryable: true,
    });
    // The blocker's cookies must not overwrite the working jar.
    expect(client.toJSON().cookies).toEqual({ SERVERID: "server-1" });

    // The request never reached Akinator, so retrying the same
    // continue() is safe and now succeeds.
    mockGotScraping.mockResolvedValueOnce(response({
      step: 4, progression: 55, question: "Next question?", completion: "OK",
    }));
    const result = await client.continue();
    expect(result.question).toBe("Next question?");
  });

  it("winResult is undefined before a win and guess rides along on the win result", async () => {
    const client = await startClient();
    expect(client.winResult).toBeUndefined();

    mockGotScraping.mockResolvedValueOnce(response({
      id_proposition: "42",
      name_proposition: "Test character",
      description_proposition: "A test",
      step: 3, progression: 99,
    }));
    const result = await client.answer(Answers.Yes);
    expect(result.won).toBe(true);
    if (result.won) {
      expect(result.guess.name).toBe("Test character");
    }
    expect(client.winResult?.name).toBe("Test character");
  });

  it("serialize()/deserialize() round-trip and legacy history arrays still restore", async () => {
    const client = await startClient();
    mockGotScraping.mockResolvedValueOnce(response({
      step: 2, progression: 10, question: "Second question?", completion: "OK",
    }));
    await client.answer(Answers.Yes);

    const restored = AkinatorClient.deserialize(client.serialize());
    expect(restored.toJSON()).toEqual(client.toJSON());
    expect(() => AkinatorClient.deserialize("not json")).toThrow(/Invalid session data/);

    // Legacy (pre-1.4.0) saves stored history as a snapshot array.
    const legacy = { ...client.toJSON(), history: [{ step: 1 }, { step: 2 }] };
    const fromLegacy = AkinatorClient.fromJSON(legacy as any);
    expect(fromLegacy.toJSON().history).toBe(2);
  });

  it("start() surfaces a challenge on / or /game as ANTI_BOT_CHALLENGE, not a bare HTTP 403", async () => {
    const challenge = '<html><script src="/cdn-cgi/challenge-platform/x.js"></script>Just a moment...</html>';

    // Challenged already on the homepage GET (e.g. en/ru subdomains).
    mockGotScraping.mockResolvedValueOnce(response(challenge, 403, { "cf-mitigated": "challenge" }));
    const client = new AkinatorClient({ language: Languages.English, transport: "web" });
    await expect(client.start()).rejects.toMatchObject({
      code: "ANTI_BOT_CHALLENGE",
      retryable: true,
    });
    expect(client.started).toBe(false);

    // Homepage passes, but POST /game is challenged with 403.
    mockGotScraping.mockResolvedValueOnce(response("", 200));
    mockGotScraping.mockResolvedValueOnce(response(challenge, 403));
    await expect(client.start()).rejects.toMatchObject({
      code: "ANTI_BOT_CHALLENGE",
      retryable: true,
    });
    expect(client.started).toBe(false);
  });

  it("constructor cookies are sent (sanitized) and fromJSON options win over stored ones", async () => {
    const client = await startClient({
      ua: "TestBrowser/1.0",
      cookies: { cf_clearance: "clear-token", "bad;name": "x", evil: "a;b" },
    });
    const firstCall = mockGotScraping.mock.calls[0][0] as any;
    expect(firstCall.headers["user-agent"]).toBe("TestBrowser/1.0");
    expect(firstCall.headers.cookie).toContain("cf_clearance=clear-token");
    expect(firstCall.headers.cookie).not.toContain("bad;name");
    expect(firstCall.headers.cookie).not.toContain("evil");
    expect(client.toJSON().cookies).toMatchObject({ cf_clearance: "clear-token" });

    const restored = AkinatorClient.deserialize(client.serialize(), {
      cookies: { SERVERID: "override-1" },
    });
    expect(restored.toJSON().cookies).toMatchObject({
      cf_clearance: "clear-token",
      SERVERID: "override-1",
    });
  });

  it("beforeRequest runs before every transport request, in order", async () => {
    const seen: Array<{ method: string; url: string }> = [];
    const client = await startClient({
      beforeRequest: async (info) => { seen.push(info); },
    });
    expect(seen.map((s) => s.method)).toEqual(["GET", "POST"]);
    expect(seen[0].url).toContain(".akinator.com/");
    expect(seen[1].url).toContain("/game");

    mockGotScraping.mockResolvedValueOnce(response({
      step: 2, progression: 10, question: "Second question?",
    }));
    await client.answer(Answers.Yes);
    expect(seen.map((s) => s.method)).toEqual(["GET", "POST", "POST"]);
    expect(seen[2].url).toContain("/answer");
  });

  it("cfSolverUrl solves a challenged start once and retries with the solver UA/cookies", async () => {
    const challenge = '<html><title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/x.js"></script></html>';
    mockGotScraping.mockResolvedValueOnce(response(challenge, 403, { "cf-mitigated": "challenge" }));
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({
      ok: true,
      cf_clearance: "clear-1",
      userAgent: "SolverUA/1.0",
      cookies: [
        { name: "cf_clearance", value: "clear-1", domain: ".akinator.com" },
        { name: "SERVERID250165", value: "srv-1", domain: "en.akinator.com" },
        { name: "unrelated", value: "nope", domain: "example.com" },
      ],
    }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    mockGotScraping.mockResolvedValueOnce(response("", 200));
    mockGotScraping.mockResolvedValueOnce(response(GAME_HTML));

    const client = new AkinatorClient({ language: Languages.English, cfSolverUrl: "http://127.0.0.1:3010/", transport: "web" });
    const result = await client.start();
    expect(result.question).toBe("First question?");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toBe("http://127.0.0.1:3010/managed");
    const retryGet = mockGotScraping.mock.calls[1][0] as any;
    expect(retryGet.headers["user-agent"]).toBe("SolverUA/1.0");
    expect(retryGet.headers.cookie).toContain("cf_clearance=clear-1");
    expect(retryGet.headers.cookie).not.toContain("unrelated");
  });

  it("cfSolverUrl failure surfaces as ANTI_BOT_CHALLENGE without retrying the operation", async () => {
    const challenge = '<html><title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/x.js"></script></html>';
    mockGotScraping.mockResolvedValueOnce(response(challenge, 403, { "cf-mitigated": "challenge" }));
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: "nope" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const client = new AkinatorClient({ language: Languages.English, cfSolverUrl: "http://127.0.0.1:3010", transport: "web" });
    await expect(client.start()).rejects.toMatchObject({ code: "ANTI_BOT_CHALLENGE" });
    expect(mockGotScraping).toHaveBeenCalledTimes(1);
  });

  it("submitWin rejects a challenge page served with 200 and keeps the win for retry", async () => {
    const client = await startClient();
    mockGotScraping.mockResolvedValueOnce(response({
      id_proposition: "42", name_proposition: "Test character", step: 3,
    }));
    await client.answer(Answers.Yes);
    expect(client.won).toBe(true);

    // Cloudflare can serve the challenge page with HTTP 200 — a
    // status-only check would blindly count it as a confirmed win.
    mockGotScraping.mockResolvedValueOnce(
      response('<html><script src="/cdn-cgi/challenge-platform/x.js"></script>Vml0YWwgQVBJIGJsb2NrZWQ=</html>', 200)
    );
    await expect(client.submitWin()).rejects.toMatchObject({
      code: "ANTI_BOT_CHALLENGE",
      retryable: true,
    });
    expect(client.won).toBe(true);

    // A normal redirect is still a successful confirmation.
    mockGotScraping.mockResolvedValueOnce(response("", 302));
    await expect(client.submitWin()).resolves.toBeUndefined();
  });
});
