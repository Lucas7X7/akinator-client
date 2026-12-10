import { createServer } from "node:http";
import { AkinatorClient, Languages, Themes, Answers } from "akinator-client";

const PORT = process.env.PORT || 3000;

// Plays one full game over the direct transport and exercises
// continue() after the proposal, then reports what happened.
async function runSmokeGame() {
  const startedAt = Date.now();
  const aki = new AkinatorClient({
    language: Languages.English,
    theme: Themes.Character,
    timeout: 30000,
  });

  const first = await aki.start();
  let guard = 0;
  while (!aki.won && !aki.ko && guard < 80) {
    await aki.answer(Answers.Yes);
    guard++;
  }

  const result = {
    ok: false,
    firstQuestion: first.question,
    answersGiven: guard,
    proposal: aki.won ? aki.winResult?.name ?? null : null,
    ko: aki.ko,
    durationMs: Date.now() - startedAt,
  };

  if (!aki.won) {
    result.stage = "no-proposal";
    return result;
  }

  const next = await aki.continue();
  result.ok = next.won === false && !!next.question;
  result.stage = "continue";
  result.afterContinue = { step: next.step, question: next.question };
  result.durationMs = Date.now() - startedAt;
  return result;
}

const server = createServer(async (req, res) => {
  const sendJson = (status, payload) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(payload, null, 2));
  };

  try {
    if (req.url === "/" || req.url === "/healthz") {
      sendJson(200, { ok: true, service: "akinator-client render smoke" });
    } else if (req.url === "/smoke") {
      sendJson(200, await runSmokeGame());
    } else {
      sendJson(404, { ok: false, error: "not found (try / or /smoke)" });
    }
  } catch (err) {
    sendJson(200, {
      ok: false,
      stage: "error",
      code: err.code ?? null,
      retryable: err.retryable ?? null,
      message: err.message,
    });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`akinator smoke listening on port ${PORT}`);
});
