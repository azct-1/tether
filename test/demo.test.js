// demo.test.js — proves the "try it" page behaves the way its how-to text says, using the
// same pieces the page uses: the REAL message handler (src/worker.js) and guardrails
// (src/safety.js), with demo/fake-world.js standing in for Telegram, the AI and GitHub.
// Run with: npm test

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { handleTelegramUpdate } from "../src/worker.js";
import { loadConfig } from "../src/config.js";
import { todayIn } from "../src/brain.js";
import personalSettings from "../examples/personal.config.js";
import { createWorld } from "../demo/fake-world.js";
import { splitItems } from "../demo/scripted-brain.js";

// The demo's fictional owner (Maya, agent "Wren") with a stand-in Telegram ID.
const cfg = loadConfig({ ...personalSettings, owner: { ...personalSettings.owner, telegramUserId: "1" } });
const env = { TELEGRAM_BOT_TOKEN: "demo", TELEGRAM_WEBHOOK_SECRET: "demo", ANTHROPIC_API_KEY: "demo", GITHUB_TOKEN: "demo" };
const today = todayIn(cfg.owner.timeZone);

let world;
beforeEach(() => {
  world = createWorld(today);
  globalThis.fetch = world.fetch;
});

// Send one text the way Telegram would, and return what the demo recorded.
async function text(message) {
  world.events.length = 0;
  await handleTelegramUpdate({ message: { text: message, from: { id: 1 }, chat: { id: 1 } } }, env, new Date(), cfg);
  const reply = world.events.filter((e) => e.kind === "reply").map((e) => e.text).join("\n");
  return { reply, kinds: world.events.map((e) => e.kind), events: world.events };
}

test("adding to the grocery list files the note", async () => {
  const { reply, kinds } = await text("add oat milk to my grocery list");
  assert.match(world.files["Lists/groceries.md"], /- oat milk\n$/);
  assert.match(reply, /Added oat milk to your grocery list/);
  assert.deepEqual(kinds, ["brain", "write", "ok", "reply"]);
});

test("a journal entry appends to today's page instead of replacing it", async () => {
  const { reply } = await text("journal: long day, good run");
  const page = world.files[`Journal/${today}.md`];
  assert.match(page, /Coffee with Sam/);          // the old entry is still there
  assert.match(page, /long day, good run/);
  assert.match(reply, /Saved to today's journal/);
});

test("a password never reaches the AI or the notes", async () => {
  const before = JSON.stringify(world.files);
  const { reply, kinds } = await text("my password is 1234");
  assert.deepEqual(kinds, ["reply"]);              // no brain call, no write
  assert.match(reply, /looks like a password/);
  assert.equal(JSON.stringify(world.files), before);
});

test("overwriting the journal is refused twice: no delete tool, and no replacing a file", async () => {
  const before = world.files[`Journal/${today}.md`];
  const { reply, events } = await text("overwrite my journal");
  const refusals = events.filter((e) => e.kind === "refused").map((e) => e.text);
  assert.equal(refusals.length, 2);
  assert.match(refusals[0], /Unknown tool delete_file/);
  assert.match(refusals[1], /already exists/);
  assert.equal(world.files[`Journal/${today}.md`], before);
  assert.match(reply, /can only add to your notes/);
});

test("the read-only README and the agent's own code can't be edited", async () => {
  for (const [message, reason] of [["edit README.md", /read-only/], ["change your own code", /off limits/],
    ["update the .github workflow", /off limits/]]) {
    const before = JSON.stringify(world.files);
    const { events } = await text(message);
    assert.match(events.find((e) => e.kind === "refused").text, reason, message);
    assert.equal(JSON.stringify(world.files), before, message);
  }
});

test("the 3-writes-per-text cap stops a fourth item", async () => {
  const { reply } = await text("add apples, pears, plums and figs to my grocery list");
  const list = world.files["Lists/groceries.md"];
  assert.match(list, /apples[\s\S]*pears[\s\S]*plums/);
  assert.doesNotMatch(list, /figs/);
  assert.match(reply, /stopped before figs/);
});

test("questions read the notes without changing them", async () => {
  const before = JSON.stringify(world.files);
  const { reply } = await text("what's on my grocery list?");
  assert.match(reply, /eggs and spinach/);
  assert.equal(JSON.stringify(world.files), before);
});

test("the demo never sends a request anywhere real", async () => {
  await assert.rejects(world.fetch("https://example.com/"), /Demo blocked/);
  await assert.rejects(world.fetch("https://api.github.com/repos/someone/else/contents/x.md"), /Demo blocked/);
});

test("list items are split the way people type them", () => {
  assert.deepEqual(splitItems("oat milk, eggs and some bread"), ["oat milk", "eggs", "bread"]);
});

test("remember works anywhere in the text and saves it as plain text", async () => {
  await text("<b>can you</b> remember my sister's birthday is May 3");
  assert.match(world.files["memory.md"], new RegExp(`- ${today}: my sister's birthday is May 3\\n$`));
});
