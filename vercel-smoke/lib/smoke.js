import { AkinatorClient, Languages, Themes, Answers } from "akinator-client";

// Plays one full game over the direct transport and exercises
// continue() after the proposal, then reports what happened.
export async function runSmokeGame() {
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

export function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload, null, 2));
}
