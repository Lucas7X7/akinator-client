// Live smoke test against the real Akinator service.
// Plays a full game over the direct transport and verifies that
// continue() works from the current egress IP (e.g. a datacenter
// IP in CI). Exits non-zero if the game cannot be completed or
// /exclude is challenged from this network.
//
// Primary language defaults to Portuguese: as of Dec 2026 the en/ru
// subdomains are challenged for plain HTTP clients (#10), so English
// runs only as an informational probe that never fails the job
// (unless explicitly selected via LIVE_SMOKE_LANGUAGE=en).
import { AkinatorClient, Languages, Themes, Answers } from "../dist/esm/index.js";

const PRIMARY = process.env.LIVE_SMOKE_LANGUAGE || Languages.Portuguese;
const CF_SOLVER_URL = process.env.LIVE_SMOKE_CF_SOLVER_URL || process.env.CF_SOLVER_URL || "";

async function attempt(n, language = PRIMARY) {
  const aki = new AkinatorClient({
    language,
    theme: Themes.Character,
    timeout: 30000,
    ...(CF_SOLVER_URL ? { cfSolverUrl: CF_SOLVER_URL } : {}),
  });
  try {
    await aki.start();
  } catch (err) {
    console.log(`attempt ${n} [${language}]: start() FAILED code=${err.code ?? "?"} — ${err.message}`);
    return false;
  }

  try {
    let guard = 0;
    while (!aki.won && !aki.ko && guard < 80) {
      await aki.answer(Answers.Yes);
      guard++;
    }
    if (!aki.won) {
      console.log(`attempt ${n} [${language}]: no proposal after ${guard} answers (ko=${aki.ko})`);
      return false;
    }
    console.log(`attempt ${n} [${language}]: proposal "${aki.winResult?.name}" after ${guard} answers`);
  } catch (err) {
    console.log(`attempt ${n} [${language}]: game FAILED code=${err.code ?? "?"} — ${err.message}`);
    return false;
  }

  try {
    const next = await aki.continue();
    console.log(`attempt ${n} [${language}]: continue() OK -> step=${next.step} q="${next.question}"`);
    return next.won === false && !!next.question;
  } catch (err) {
    console.log(
      `attempt ${n} [${language}]: continue() FAILED code=${err.code ?? "?"}` +
        (err.code === "ANTI_BOT_CHALLENGE"
          ? " — /exclude was challenged from this egress IP (datacenter)"
          : ` — ${err.message}`)
    );
    return false;
  }
}

let primaryOk = false;
for (let n = 1; n <= 2; n++) {
  if (await attempt(n)) {
    primaryOk = true;
    break;
  }
}

if (PRIMARY !== Languages.English) {
  const enOk = await attempt("en-probe", Languages.English);
  console.log(`en probe (informational, see #10): ${enOk ? "PASS" : "blocked/failed (known issue, not gating)"}`);
}

console.log(primaryOk ? "LIVE SMOKE PASS" : "LIVE SMOKE FAIL");
process.exit(primaryOk ? 0 : 1);
