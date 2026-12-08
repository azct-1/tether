// check-config.mjs — checks agent.config.js and shows what the agent will be told.
//
//   npm run check-config
//
// Run it after every settings change. It catches mistakes (bad time zone, missing repo name,
// a key pasted by accident, a limit set above the safety cap) before anything is deployed,
// and prints the system prompt so you can read exactly how your agent will behave.
// It makes no network calls and costs nothing.

import { getConfig, TELEGRAM_ID_PLACEHOLDER } from "../src/config.js";
import { systemPrompt, todayIn } from "../src/brain.js";

try {
  const cfg = getConfig();
  console.log(`\n✔ agent.config.js looks good: ${cfg.agent.name}, working for ${cfg.owner.name}.`);
  console.log(`  Notes repo: ${cfg.notes.repoOwner}/${cfg.notes.repoName} (${cfg.notes.branch})`);
  console.log(`  Read-only for the agent: ${[...cfg.protectedPaths.files, ...cfg.protectedPaths.folders].join(", ")}`);
  console.log(`  Model: ${cfg.model} · limits: ${JSON.stringify(cfg.limits)}`);
  if (cfg.owner.telegramUserId === TELEGRAM_ID_PLACEHOLDER) {
    console.log("\n⚠ owner.telegramUserId is still the placeholder, so the agent will ignore every message.");
    console.log("  Run `npm run find-my-id` and paste your number in (SETUP Step 3).");
  }
  console.log("\n----- System prompt the agent will get -----\n");
  console.log(systemPrompt(cfg, todayIn(cfg.owner.timeZone)));
  console.log("\n--------------------------------------------\n");
} catch (err) {
  console.error(`\n✖ ${err.message}\n`);
  process.exitCode = 1;
}
