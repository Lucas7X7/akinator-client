// Live smoke test against the real Akinator service.
// Plays a full game over the direct transport and verifies that
// continue() works from the current egress IP (e.g. a datacenter
// IP in CI). Exits non-zero if the game cannot be completed or
// /exclude is challenged from this network.
import { AkinatorClient, Languages, Themes, Answers } from "../dist/esm/index.js";

async function attempt(n) {
  const aki = new AkinatorClient({
    language: Languages.English,
    theme: Themes.Character,
    timeout: 30000,
  });
  await aki.start();
  let guard = 0;
  while (!aki.won && !aki.ko && guard < 80) {
    await aki.answer(Answers.Yes);
    guard++;
  }
  if (!aki.won) {
    console.log(`attempt ${n}: no proposal after ${guard} answers (ko=${aki.ko})`);
    return false;
  }
  console.log(`attempt ${n}: proposal "${aki.winResult?.name}" after ${guard} answers`);

  try {
    const next = await aki.continue();
    console.log(`attempt ${n}: continue() OK -> step=${next.step} q="${next.question}"`);
    return next.won === false && !!next.question;
  } catch (err) {
    console.log(
      `attempt ${n}: continue() FAILED code=${err.code ?? "?"}` +
        (err.code === "ANTI_BOT_CHALLENGE"
          ? " — /exclude was challenged from this egress IP (datacenter)"
          : ` — ${err.message}`)
    );
    return false;
  }
}

for (let n = 1; n <= 2; n++) {
  if (await attempt(n)) {
    console.log("LIVE SMOKE PASS");
    process.exit(0);
  }
}
console.log("LIVE SMOKE FAIL");
process.exit(1);
