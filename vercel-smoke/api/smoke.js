import { runSmokeGame, sendJson } from "../lib/smoke.js";

export default async function handler(req, res) {
  try {
    sendJson(res, 200, await runSmokeGame());
  } catch (err) {
    sendJson(res, 200, {
      ok: false,
      stage: "error",
      code: err.code ?? null,
      retryable: err.retryable ?? null,
      message: err.message,
    });
  }
}
