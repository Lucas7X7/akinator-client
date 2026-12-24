import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGotScraping = vi.fn();
vi.mock("got-scraping", () => ({
  gotScraping: (...args: unknown[]) => mockGotScraping(...args),
}));

import { AkinatorClient, Answers, Languages, Themes } from "./index.js";
import { parseInstancesXml, parseAnswerScores, unescapeHtml, clearInstancesCache } from "./mobile.js";

const response = (body: unknown, statusCode = 200, headers: Record<string, unknown> = {}) => ({
  statusCode,
  body: typeof body === "string" ? body : JSON.stringify(body),
  headers,
});

const INSTANCES_XML = `<INSTANCES>
<INSTANCE><LANGUAGE><LANG_ID>en</LANG_ID></LANGUAGE><SUBJECT><SUBJ_ID>1</SUBJ_ID></SUBJECT><URL_BASE_WS>https://srv-test.example:9619/ws</URL_BASE_WS><CANDIDATS><URL>https://srv-test.example:9619/ws</URL><URL>https://srv2.example/ws/</URL></CANDIDATS></INSTANCE>
<INSTANCE><LANGUAGE><LANG_ID>pt</LANG_ID></LANGUAGE><SUBJECT><SUBJ_ID>1</SUBJ_ID></SUBJECT><URL_BASE_WS>https://srv-pt.example/ws</URL_BASE_WS></INSTANCE>
</INSTANCES>`;

const NEW_SESSION = {
  completion: "OK",
  parameters: {
    identification: { channel: 0, session: "sess-1", signature: "sig-1", challenge_auth: "x" },
    step_information: {
      question: "Is your character real?",
      step: "0",
      progression: "0.00000",
      answers: [{ answer: "Yes" }, { answer: "No" }],
      trouvitudes_reponses: [{ reponse: "1" }],
    },
  },
};

const GAME_HTML =
  '<input type="hidden" name="session" value="session-1">' +
  '<p id="question-label">First question?</p>';

const callUrl = (index: number): string => String((mockGotScraping.mock.calls[index][0] as any).url);
const callOpts = (index: number): any => mockGotScraping.mock.calls[index][0];

async function startMobileClient(options: ConstructorParameters<typeof AkinatorClient>[0] = {}) {
  mockGotScraping.mockResolvedValueOnce(response(INSTANCES_XML));
  mockGotScraping.mockResolvedValueOnce(response(NEW_SESSION));
  const client = new AkinatorClient({ language: Languages.English, transport: "mobile", ...options });
  const result = await client.start();
  return { client, result };
}

function answerBody(progression: string, question = "Next question?") {
  return {
    completion: "OK",
    parameters: { question, step: "1", progression, answers: [{ answer: "Yes" }] },
  };
}

describe("mobile transport helpers", () => {
  it("parses the instances directory (dedupe, trailing slash, https-only)", () => {
    const xml = `<INSTANCES>
      <INSTANCE><LANGUAGE><LANG_ID>EN</LANG_ID></LANGUAGE><SUBJECT><SUBJ_ID>1</SUBJ_ID></SUBJECT>
      <URL_BASE_WS>https://a.example/ws/</URL_BASE_WS>
      <CANDIDATS><URL>https://a.example/ws</URL><URL>http://insecure.example/ws</URL><URL>https://user:pass@b.example/ws</URL></CANDIDATS></INSTANCE>
    </INSTANCES>`;
    const map = parseInstancesXml(xml);
    expect(map.get("en|1")).toEqual(["https://a.example/ws"]);
  });

  it("unescapes HTML entities in questions/names", () => {
    expect(unescapeHtml("Tom &amp; Jerry &#65; &#x42; &quot;q&quot;")).toBe('Tom & Jerry A B "q"');
  });

  it("rejects an unknown transport option", () => {
    expect(() => new AkinatorClient({ transport: "carrier-pigeon" as any })).toThrow(/Invalid transport/);
  });
});

describe("mobile transport", () => {
  beforeEach(() => {
    mockGotScraping.mockReset();
    clearInstancesCache();
  });

  it("starts on mobile: directory + new_session, Android UA, uid", async () => {
    const { client, result } = await startMobileClient();
    expect(result.question).toBe("Is your character real?");
    expect(client.activeTransport).toBe("mobile");
    expect(client.started).toBe(true);
    expect(callUrl(0)).toContain("instances_v2.php");
    expect(callOpts(0).headers["user-agent"]).toContain("Android");
    expect(callUrl(1)).toContain("srv-test.example:9619/ws/new_session");
    expect(callUrl(1)).toContain("partner=410");
    expect(callUrl(1)).toMatch(/uid=[0-9a-f]{16}/);
  });

  it("answers on mobile and tracks history", async () => {
    const { client } = await startMobileClient();
    mockGotScraping.mockResolvedValueOnce(response(answerBody("43.5")));
    const result = await client.answer(Answers.Yes);
    expect(result.question).toBe("Next question?");
    expect(client.step).toBe(1);
    expect(client.toJSON().history).toBe(1);
    expect(callUrl(2)).toContain("/ws/answer");
    expect(callUrl(2)).toContain("answer=0");
    expect(callUrl(2)).toContain("session=sess-1");
  });

  it("probes list at high progression, wins, then continue() excludes and asks again", async () => {
    const { client } = await startMobileClient();
    mockGotScraping.mockResolvedValueOnce(response(answerBody("85.8", "Is he Portuguese?")));
    mockGotScraping.mockResolvedValueOnce(response({
      completion: "OK",
      parameters: {
        elements: [
          { element: { id: "4448", name: "Cristiano &amp; Ronaldo", description: "Soccer player", absolute_picture_path: "https://img/x.jpg", flag_photo: "1", pseudo: "someone", valide_contrainte: "1" } },
        ],
      },
    }));
    const won = await client.answer(Answers.Yes);
    expect(won.won).toBe(true);
    if (won.won) expect(won.guess.name).toBe("Cristiano & Ronaldo");
    expect(client.winResult?.pictureUrl).toBe("https://img/x.jpg");
    expect(callUrl(3)).toContain("/ws/list");

    mockGotScraping.mockResolvedValueOnce(response({ completion: "OK", parameters: {} }));
    mockGotScraping.mockResolvedValueOnce(response({
      completion: "OK",
      parameters: { question: "After the exclusion?", step: "4", progression: "50", answers: [{ answer: "Yes" }] },
    }));
    const next = await client.continue();
    expect(next.question).toBe("After the exclusion?");
    expect(client.won).toBe(false);
    expect(callUrl(4)).toContain("/ws/exclusion");
    expect(callUrl(4)).toContain("element=4448");
    expect(callUrl(5)).toContain("/ws/answer");
    expect(callUrl(5)).toContain("step=-1");
  });

  it("submitWin() calls mobile choice with the proposed element", async () => {
    const { client } = await startMobileClient();
    mockGotScraping.mockResolvedValueOnce(response(answerBody("90")));
    mockGotScraping.mockResolvedValueOnce(response({
      completion: "OK",
      parameters: { elements: [{ element: { id: "7", name: "X", description: "Y", valide_contrainte: "1" } }] },
    }));
    await client.answer(Answers.No);
    expect(client.won).toBe(true);
    mockGotScraping.mockResolvedValueOnce(response({ completion: "OK", parameters: {} }));
    await client.submitWin();
    expect(callUrl(4)).toContain("/ws/choice");
    expect(callUrl(4)).toContain("element=7");
  });

  it("back() goes through cancel_answer on mobile", async () => {
    const { client } = await startMobileClient();
    mockGotScraping.mockResolvedValueOnce(response(answerBody("43.5")));
    await client.answer(Answers.Yes);
    mockGotScraping.mockResolvedValueOnce(response(answerBody("0", "Is your character real?")));
    const result = await client.back();
    expect(result.question).toBe("Is your character real?");
    expect(client.toJSON().history).toBe(0);
    expect(callUrl(3)).toContain("/ws/cancel_answer");
  });

  it("retries the next mobile server after a retryable start rejection", async () => {
    mockGotScraping.mockResolvedValueOnce(response(INSTANCES_XML));
    mockGotScraping.mockResolvedValueOnce(response({ completion: "KO - REFUSED", parameters: {} }));
    mockGotScraping.mockResolvedValueOnce(response(NEW_SESSION));
    const client = new AkinatorClient({ language: Languages.English, transport: "mobile" });
    await client.start();
    expect(client.activeTransport).toBe("mobile");
    expect(callUrl(1)).toContain("srv-test.example");
    expect(callUrl(2)).toContain("srv2.example");
  });

  it("child mode sends question_filter=cat=1 on new_session", async () => {
    await startMobileClient({ childMode: true });
    expect(callUrl(1)).toContain("question_filter=cat%3D1");
  });

  it("mobile-only start fails clearly when the combo is not in the directory", async () => {
    mockGotScraping.mockResolvedValueOnce(response(INSTANCES_XML));
    const client = new AkinatorClient({ language: Languages.English, theme: Themes.Objects, transport: "mobile" });
    await expect(client.start()).rejects.toThrow(/mobile transport is not available/);
  });

  it("auto falls back to mobile when the web start is challenged", async () => {
    const challenge = '<html><title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/x.js"></script></html>';
    mockGotScraping.mockResolvedValueOnce(response(challenge, 403, { "cf-mitigated": "challenge" }));
    mockGotScraping.mockResolvedValueOnce(response(INSTANCES_XML));
    mockGotScraping.mockResolvedValueOnce(response(NEW_SESSION));
    const client = new AkinatorClient({ language: Languages.English }); // auto is the default
    const result = await client.start();
    expect(result.question).toBe("Is your character real?");
    expect(client.activeTransport).toBe("mobile");
    expect(callUrl(0)).toContain(".akinator.com/");
    expect(callUrl(1)).toContain("instances_v2.php");
  });

  it("auto tries mobile before the cfSolverUrl solver when web is challenged", async () => {
    const challenge = '<html><title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/x.js"></script></html>';
    mockGotScraping.mockResolvedValueOnce(response(challenge, 403, { "cf-mitigated": "challenge" }));
    // Mobile directory comes back empty: mobile cannot start, so the
    // solver path must take over and retry on the web.
    mockGotScraping.mockResolvedValueOnce(response("<INSTANCES></INSTANCES>"));
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ ok: true, cf_clearance: "clear-1", userAgent: "SolverUA/1.0", cookies: [{ name: "cf_clearance", value: "clear-1", domain: ".akinator.com" }] }),
      { status: 200, headers: { "content-type": "application/json" } }
    ));
    vi.stubGlobal("fetch", fetchMock);
    mockGotScraping.mockResolvedValueOnce(response("", 200));
    mockGotScraping.mockResolvedValueOnce(response(GAME_HTML));

    const client = new AkinatorClient({ language: Languages.English, cfSolverUrl: "http://127.0.0.1:3010" });
    const result = await client.start();
    expect(result.question).toBe("First question?");
    expect(client.activeTransport).toBe("web");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("restores a mobile game from toJSON()/fromJSON() and keeps playing on mobile", async () => {
    const { client } = await startMobileClient();
    mockGotScraping.mockResolvedValueOnce(response(answerBody("43.5")));
    await client.answer(Answers.Yes);

    const restored = AkinatorClient.fromJSON(client.toJSON());
    expect(restored.activeTransport).toBe("mobile");
    expect(restored.toJSON().mobileBaseUrl).toContain("srv-test.example");
    expect(restored.toJSON().mobileExcludedIds).toEqual([]);

    mockGotScraping.mockResolvedValueOnce(response(answerBody("50", "Third?")));
    const result = await restored.answer(Answers.No);
    expect(result.question).toBe("Third?");
    expect(callUrl(mockGotScraping.mock.calls.length - 1)).toContain("srv-test.example");
  });

  it("derives akitude from answer scores and restores it on back()", async () => {
    expect(parseAnswerScores('[{"reponse":"90"},{"reponse":10},{"reponse":"10"},{"reponse":"10"},{"reponse":"10"}]'))
      .toEqual([90, 10, 10, 10, 10]);
    const scoredSession = {
      ...NEW_SESSION,
      parameters: {
        ...NEW_SESSION.parameters,
        step_information: {
          ...NEW_SESSION.parameters.step_information,
          trouvitudes_reponses: JSON.stringify([
            { reponse: "90" }, { reponse: "10" }, { reponse: "10" }, { reponse: "10" }, { reponse: "10" },
          ]),
        },
      },
    };
    mockGotScraping.mockResolvedValueOnce(response(INSTANCES_XML));
    mockGotScraping.mockResolvedValueOnce(response(scoredSession));
    const client = new AkinatorClient({ language: Languages.English, transport: "mobile" });
    const started = await client.start();
    expect(started.akitude).toBe("defi.png");

    mockGotScraping.mockResolvedValueOnce(response(answerBody("43.5")));
    const answered = await client.answer(Answers.Yes);
    // score 90 at step 0: serein+ -> confiant maps to inspiration_forte
    expect(answered.akitude).toBe("inspiration_forte.png");

    mockGotScraping.mockResolvedValueOnce(response(answerBody("0", "Is your character real?")));
    const backed = await client.back();
    expect(backed.akitude).toBe("defi.png");
  });

  it("shows the proposal akitude when a guess is probed", async () => {
    const { client } = await startMobileClient();
    mockGotScraping.mockResolvedValueOnce(response(answerBody("90")));
    mockGotScraping.mockResolvedValueOnce(response({
      completion: "OK",
      parameters: { elements: [{ element: { id: "7", name: "X", description: "Y", valide_contrainte: "1" } }] },
    }));
    const won = await client.answer(Answers.Yes);
    expect(won.won).toBe(true);
    expect(won.akitude).toBe("confiant.png");
  });

  it("skips a blocked candidate when a valid one follows in the list", async () => {
    const { client } = await startMobileClient();
    mockGotScraping.mockResolvedValueOnce(response(answerBody("90")));
    mockGotScraping.mockResolvedValueOnce(response({
      completion: "OK",
      parameters: {
        elements: [
          { element: { id: "1", name: "Hidden", description: "blocked", valide_contrainte: "0" } },
          { element: { id: "2", name: "Visible", description: "ok", valide_contrainte: "1" } },
        ],
      },
    }));
    const won = await client.answer(Answers.Yes);
    expect(won.won).toBe(true);
    if (won.won) expect(won.guess.propositionId).toBe(2);
  });

  it("ends as KO when every probed candidate is blocked", async () => {
    const { client } = await startMobileClient();
    mockGotScraping.mockResolvedValueOnce(response(answerBody("90")));
    mockGotScraping.mockResolvedValueOnce(response({
      completion: "OK",
      parameters: { elements: [{ element: { id: "1", name: "Hidden", description: "blocked", valide_contrainte: "0" } }] },
    }));
    const result = await client.answer(Answers.Yes);
    expect(result.ko).toBe(true);
    expect(result.won).toBe(false);
  });

  it("continue() probes for a fresh guess right after the exclusion", async () => {
    const { client } = await startMobileClient();
    mockGotScraping.mockResolvedValueOnce(response(answerBody("90")));
    mockGotScraping.mockResolvedValueOnce(response({
      completion: "OK",
      parameters: { elements: [{ element: { id: "7", name: "First", description: "Y", valide_contrainte: "1" } }] },
    }));
    await client.answer(Answers.Yes);
    expect(client.won).toBe(true);

    mockGotScraping.mockResolvedValueOnce(response({ completion: "OK", parameters: {} }));
    mockGotScraping.mockResolvedValueOnce(response({
      completion: "OK",
      parameters: { question: "Next?", step: "4", progression: "85", answers: [{ answer: "Yes" }] },
    }));
    mockGotScraping.mockResolvedValueOnce(response({
      completion: "OK",
      parameters: { elements: [{ element: { id: "8", name: "Second", description: "Z", valide_contrainte: "1" } }] },
    }));
    const next = await client.continue();
    expect(next.won).toBe(true);
    if (next.won) expect(next.guess.propositionId).toBe(8);
  });

  it("restored mobile session on a delisted server fails cleanly before answering", async () => {
    const { client } = await startMobileClient();
    const saved = { ...client.toJSON(), mobileBaseUrl: "https://srv-gone.example/ws" };
    const restored = AkinatorClient.fromJSON(saved);
    clearInstancesCache();
    mockGotScraping.mockResolvedValueOnce(response(INSTANCES_XML));
    const callsBefore = mockGotScraping.mock.calls.length;
    await expect(restored.answer(Answers.Yes)).rejects.toThrow(/no longer available/);
    // Only the directory lookup happened; no mutating request was sent.
    expect(mockGotScraping.mock.calls.length).toBe(callsBefore + 1);
    expect(callUrl(callsBefore)).toContain("instances_v2.php");
  });
});
