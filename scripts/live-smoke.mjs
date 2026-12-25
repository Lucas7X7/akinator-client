// Live smoke test against the real Akinator service.
// Plays a full game over the direct transport and verifies that
// continue() works from the current egress IP (e.g. a datacenter
// IP in CI). Exits non-zero if the game cannot be completed or
// /exclude is challenged from this network.
//
// Primary language defaults to Portuguese on the web transport:
// as of Dec 2026 the en/ru *web* subdomains are challenged for
// plain HTTP clients (#10). English is therefore gated through the
// mobile transport instead (no solver involved): the default
// "auto" transport falls back to mobile when the web start is
// challenged, and transport:"mobile" plays the whole game over
// Akinator's mobile JSON API. A solver-backed English probe
// (transport:"web" + CF_SOLVER_URL) stays informational only and
// runs solely when a solver is provided externally; CI no longer
// installs one.
import { AkinatorClient, Languages, Themes, Answers } from "../dist/esm/index.js";

const PRIMARY = process.env.LIVE_SMOKE_LANGUAGE || Languages.Portuguese;
const CF_SOLVER_URL = process.env.LIVE_SMOKE_CF_SOLVER_URL || process.env.CF_SOLVER_URL || "";

async function attempt(n, language = PRIMARY, { transport, useSolver = true } = {}) {
  const aki = new AkinatorClient({
    language,
    theme: Themes.Character,
    timeout: 30000,
    ...(transport ? { transport } : {}),
    ...(useSolver && CF_SOLVER_URL ? { cfSolverUrl: CF_SOLVER_URL } : {}),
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
    console.log(`attempt ${n} [${language}]: proposal "${aki.winResult?.name}" after ${guard} answers (transport=${aki.activeTransport})`);
  } catch (err) {
    console.log(`attempt ${n} [${language}]: game FAILED code=${err.code ?? "?"} — ${err.message}`);
    return false;
  }

  try {
    const next = await aki.continue();
    console.log(`attempt ${n} [${language}]: continue() OK -> step=${next.step} won=${next.won} q="${next.question}"${next.won ? ` guess="${next.guess.name}"` : ""}`);
    // Success is a fresh question OR a fresh proposal: on mobile,
    // continue() probes for the next guess right after the exclusion
    // and can legitimately answer with a new guess (won=true).
    return next.won === true || (!!next.question && !next.ko);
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

let enMobileOk = true;
if (PRIMARY !== Languages.English) {
  // Gating: English over the mobile transport with no solver
  // involved. This is the path that keeps en/ru working over plain
  // HTTP while the web subdomains are challenged (#10).
  enMobileOk = await attempt("en-mobile", Languages.English, { transport: "mobile", useSolver: false });
  console.log(`en mobile gate: ${enMobileOk ? "PASS" : "FAIL"}`);

  if (CF_SOLVER_URL) {
    // Pin web so the probe actually exercises the solver path
    // (with "auto" the mobile fallback would win first). Only runs
    // when a solver was provided externally; CI no longer installs one.
    const enOk = await attempt("en-probe", Languages.English, { transport: "web" });
    console.log(`en solver probe (informational, see #10): ${enOk ? "PASS" : "blocked/failed (known issue, not gating)"}`);
  } else {
    console.log("en solver probe: skipped (no CF_SOLVER_URL configured)");
  }
}

const passed = primaryOk && enMobileOk;
console.log(passed ? "LIVE SMOKE PASS" : "LIVE SMOKE FAIL");
process.exit(passed ? 0 : 1);
