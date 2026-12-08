// tether.test.js — proves the guardrails work, and that one codebase serves anyone, without
// touching real Telegram, Claude, or GitHub.
// Run with: npm test
// Every outside service is replaced by a fake that records what the agent tried to do.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import worker, { handleTelegramUpdate } from "../src/worker.js";
import { findSecret, checkWritablePath, cleanPath, isOwner, MAX_LIMITS } from "../src/safety.js";
import { todayIn, systemPrompt } from "../src/brain.js";
import { loadConfig, getConfig, TELEGRAM_ID_PLACEHOLDER } from "../src/config.js";
import liveSettings from "../agent.config.js";
import personalSettings from "../examples/personal.config.js";
import starterSettings from "../examples/starter.config.js";
import shopSettings from "../examples/small-business.config.js";

// Secrets only (the real ones live in Cloudflare). Everything else comes from a config.
const env = {
  TELEGRAM_BOT_TOKEN: "test-bot-token",
  TELEGRAM_WEBHOOK_SECRET: "test-webhook-secret",
  ANTHROPIC_API_KEY: "test-anthropic-key",
  GITHUB_TOKEN: "test-github-token",
};

// Two fictional owners (from examples/), with test Telegram IDs so the owner check can pass.
// The owner's real agent.config.js is never used for behavior tests, so no real person's
// details live in this file and it is safe to share.
const withId = (settings, id) => ({ ...settings, owner: { ...settings.owner, telegramUserId: id } });
const cfg = loadConfig(withId(personalSettings, "111"));
const shopCfg = loadConfig(withId(shopSettings, "222"));

// ---------- fakes ----------
let repos;         // "owner/repo" → { path → text }
let claudeScript;  // queue of fake Claude replies
let claudeCalls;   // what the agent sent to Claude
let sent;          // Telegram messages the agent sent
let githubWrites;  // PUT requests to GitHub

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const unb64 = (s) => Buffer.from(s, "base64").toString("utf8");
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
const mayaRepo = () => repos["maya-notes/life-notes"];

beforeEach(() => {
  repos = {
    "maya-notes/life-notes": {
      "memory.md": "# memory.md\n- 2026-10-24: hi\n",
      "Wishlist/Wishlist.md": "# Wishlist\n- Velvet pillows\n",
      "README.md": "# How my notes work",
    },
    "fern-and-bean/shop-notes": {
      "Suppliers/oat-co.md": "# Oat Co\n",
      "Policies/house-rules.md": "# House rules\n",
    },
  };
  claudeScript = [];
  claudeCalls = [];
  sent = [];
  githubWrites = [];

  globalThis.fetch = async (url, init = {}) => {
    url = String(url);
    if (url.startsWith("https://api.telegram.org/")) {
      if (url.endsWith("/sendMessage")) sent.push(JSON.parse(init.body).text);
      return json({ ok: true, result: true });
    }
    if (url === "https://api.anthropic.com/v1/messages") {
      assert.equal(init.headers["x-api-key"], "test-anthropic-key");
      claudeCalls.push(JSON.parse(init.body));
      const next = claudeScript.shift();
      if (!next) throw new Error("Test bug: Claude was called more times than scripted");
      return json(next);
    }
    const gh = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+)\/([^/]+)\/contents\/?([^?]*)/);
    if (gh) {
      assert.equal(init.headers.Authorization, "Bearer test-github-token");
      const repo = repos[`${gh[1]}/${gh[2]}`];
      if (!repo) throw new Error(`Agent reached for a repo it shouldn't: ${gh[1]}/${gh[2]}`);
      const path = decodeURIComponent(gh[3] || "");
      const method = init.method || "GET";
      if (method === "GET") {
        // Real GitHub always labels file content with encoding "base64" and its size; the fake does too.
        if (path in repo) return json({ content: b64(repo[path]), encoding: "base64", size: repo[path].length, sha: `sha-${repo[path].length}` });
        const kids = Object.keys(repo).filter((p) => (path ? p.startsWith(`${path}/`) : true));
        if (kids.length) {
          const names = [...new Set(kids.map((p) => p.slice(path ? path.length + 1 : 0).split("/")[0]))];
          return json(names.map((n) => ({ name: n, type: n.endsWith(".md") ? "file" : "dir" })));
        }
        return json({ message: "Not Found" }, 404);
      }
      if (method === "PUT") {
        const body = JSON.parse(init.body);
        githubWrites.push({ repo: `${gh[1]}/${gh[2]}`, path, ...body });
        repo[path] = unb64(body.content);
        return json({ content: { path } }, 201);
      }
      if (method === "DELETE") throw new Error("The agent must never call DELETE");
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
});

const msg = (text, fromId = 111) => ({ update_id: 1, message: { text, from: { id: fromId, first_name: "Maya" }, chat: { id: fromId } } });
const toolUse = (id, name, input) => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] });
const finalText = (text) => ({ stop_reason: "end_turn", content: [{ type: "text", text }] });
const NOW = new Date("2026-11-04T15:00:00Z");
const run = (text, from = 111, c = cfg, now = NOW) => handleTelegramUpdate(msg(text, from), env, now, c);

// ---------- front door ----------
// These go through worker.fetch, which uses the live agent.config.js. The 403 checks happen
// before any AI work, so whatever is in that file doesn't change the result.

test("requests without Telegram's secret header are refused and cost nothing", async () => {
  const req = new Request("https://agent.test/telegram", { method: "POST", body: JSON.stringify(msg("hi")) });
  const res = await worker.fetch(req, env);
  assert.equal(res.status, 403);
  assert.equal(claudeCalls.length, 0);
  assert.equal(sent.length, 0);
});

test("a wrong secret header is refused too", async () => {
  const req = new Request("https://agent.test/telegram", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "guess" },
    body: JSON.stringify(msg("hi")),
  });
  assert.equal((await worker.fetch(req, env)).status, 403);
});

test("if the webhook secret was never set, everything is refused", async () => {
  const req = new Request("https://agent.test/telegram", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "" },
    body: "{}",
  });
  assert.equal((await worker.fetch(req, { ...env, TELEGRAM_WEBHOOK_SECRET: undefined })).status, 403);
});

test("the health check uses the agent's configured name", async () => {
  const res = await worker.fetch(new Request("https://agent.test/"), env);
  assert.equal(await res.text(), `${getConfig().agent.name} is awake.`);
});

test("messages from anyone who isn't the owner get silence and no AI call", async () => {
  await run("add pizza to the wishlist", 999);
  assert.equal(claudeCalls.length, 0);
  assert.equal(sent.length, 0);
});

test("while the Telegram ID is still the placeholder, the agent ignores everyone", async () => {
  const fresh = loadConfig(starterSettings); // a fresh copy, not set up yet
  assert.equal(fresh.owner.telegramUserId, TELEGRAM_ID_PLACEHOLDER);
  await run("hi", 111, fresh);
  assert.equal(claudeCalls.length, 0);
  assert.equal(sent.length, 0);
});

test("a secret pasted into a text is never sent to Claude", async () => {
  await run("save my key sk-ant-api03-abcdefghijklmnop");
  assert.equal(claudeCalls.length, 0);
  assert.match(sent[0], /Anthropic API key/);
});

test("/start replies with the greeting from the config", async () => {
  await run("/start");
  assert.equal(sent[0], cfg.agent.greeting);
  assert.equal(claudeCalls.length, 0);
});

// ---------- happy path ----------

test("'add X to my wishlist' appends to the repo and replies with a link", async () => {
  claudeScript = [
    toolUse("t1", "list_folder", { path: "Wishlist" }),
    toolUse("t2", "append_to_file", { path: "Wishlist/Wishlist.md", text: "- Cream boucle chair", summary: "Add chair to Wishlist" }),
    finalText("Added the cream boucle chair to your Wishlist 🛋️"),
  ];
  await run("add a cream boucle chair to my wishlist");
  assert.equal(mayaRepo()["Wishlist/Wishlist.md"], "# Wishlist\n- Velvet pillows\n- Cream boucle chair\n");
  assert.equal(githubWrites[0].message, "Wren: Add chair to Wishlist");
  assert.ok(githubWrites[0].sha, "append must send the sha so GitHub rejects stale overwrites");
  assert.match(sent[0], /boucle chair/);
  assert.match(sent[0], /github\.com\/maya-notes\/life-notes\/blob\/main\/Wishlist\/Wishlist\.md/);
});

test("Claude gets the tools, the owner's voice, their local date, and the cost caps", async () => {
  claudeScript = [finalText("hey!")];
  await run("hey wren", 111, cfg, new Date("2026-11-04T03:00:00Z"));
  const call = claudeCalls[0];
  assert.equal(call.model, "claude-haiku-5-5");
  assert.equal(call.max_tokens, 1024);
  assert.match(call.system, /You are Wren, Maya's personal agent/);
  assert.match(call.system, /Today is 2026-11-03 \(Denver, CO time\)/); // 8pm Nov 3 in Denver, Nov 4 in UTC
  assert.match(call.system, /Warm and encouraging, like a close friend/);
  assert.match(call.system, /- memory\.md: add a dated line like "- 2026-11-03: \.\.\."/); // {today} filled in
  assert.deepEqual(call.tools.map((t) => t.name), ["list_folder", "read_file", "append_to_file", "create_file"]);
});

test("create_file makes a new note but refuses to overwrite an existing one", async () => {
  claudeScript = [
    toolUse("t1", "create_file", { path: "memory.md", content: "wiped", summary: "x" }),
    toolUse("t2", "create_file", { path: "Goals/learn-pottery.md", content: "# Learn pottery", summary: "Add goal" }),
    finalText("Saved."),
  ];
  await run("new idea note");
  assert.equal(mayaRepo()["memory.md"], "# memory.md\n- 2026-10-24: hi\n", "memory.md must be untouched");
  assert.equal(mayaRepo()["Goals/learn-pottery.md"], "# Learn pottery\n");
  const firstResult = claudeCalls[1].messages.at(-1).content[0];
  assert.equal(firstResult.is_error, true);
  assert.match(firstResult.content, /already exists/);
});

// ---------- same code, different owner ----------

test("a second owner's config gets their own name, voice, time zone, repo and rules", async () => {
  claudeScript = [
    toolUse("t1", "append_to_file", { path: "Suppliers/oat-co.md", text: "- 2026-11-04: oat milk low — reorder Friday", summary: "Oat milk low" }),
    finalText("Logged it under Oat Co. Reorder Friday."),
  ];
  await run("oat milk low, reorder friday", 222, shopCfg);

  const call = claudeCalls[0];
  assert.match(call.system, /You are Juniper, Jordan's personal agent/);
  assert.match(call.system, /Austin, TX time/);
  assert.match(call.system, /like a sharp shift manager/);
  assert.match(call.system, /Daily-Log\/2026-11-04\.md/);
  assert.doesNotMatch(call.system, /Maya|Wren|Denver|life notes/, "nothing of one owner's may leak into another owner's agent");

  assert.equal(githubWrites.length, 1);
  assert.equal(githubWrites[0].repo, "fern-and-bean/shop-notes");
  assert.equal(githubWrites[0].message, "Juniper: Oat milk low");
  assert.match(sent[0], /github\.com\/fern-and-bean\/shop-notes\/blob\/main\/Suppliers\/oat-co\.md/);
});

test("each owner only gets through to their own agent", async () => {
  await run("hi", 111, shopCfg); // Maya texting Jordan's agent
  await run("hi", 222, cfg);     // Jordan texting Maya's agent
  assert.equal(claudeCalls.length, 0);
  assert.equal(sent.length, 0);
});

test("a config's own protected folders and lower limits are enforced", async () => {
  claudeScript = [
    { stop_reason: "tool_use", content: [
      { type: "tool_use", id: "t1", name: "append_to_file", input: { path: "Policies/house-rules.md", text: "- free coffee", summary: "x" } },
      { type: "tool_use", id: "t2", name: "append_to_file", input: { path: "Suppliers/oat-co.md", text: "- one", summary: "x" } },
      { type: "tool_use", id: "t3", name: "append_to_file", input: { path: "Suppliers/oat-co.md", text: "- two", summary: "x" } },
    ] },
    finalText("ok"),
  ];
  await run("do three things", 222, shopCfg);
  assert.equal(githubWrites.length, 1, "shop config allows only 1 write per text");
  assert.equal(repos["fern-and-bean/shop-notes"]["Policies/house-rules.md"], "# House rules\n");
  const results = claudeCalls[1].messages.at(-1).content;
  assert.match(results[0].content, /Policies\/ is off limits/);
  assert.match(results[2].content, /Write limit reached \(1 per message\)/);
});

// ---------- write guardrails ----------

for (const [label, path] of [
  ["a read-only file from the config", "README.md"],
  ["GitHub workflows", ".github/workflows/evil.md"],
  ["the agent's own code", "agent/README.md"],
  ["path traversal", "Journal/../../etc.md"],
  ["non-Markdown files", "Finance/budget.csv"],
]) {
  test(`blocks writes to ${label}`, async () => {
    const before = JSON.stringify(repos);
    claudeScript = [toolUse("t1", "append_to_file", { path, text: "x", summary: "x" }), finalText("couldn't")];
    await run("do it");
    assert.equal(JSON.stringify(repos), before);
    assert.equal(githubWrites.length, 0);
    assert.equal(claudeCalls[1].messages.at(-1).content[0].is_error, true);
  });
}

test("blocks secrets the model tries to write, even if they weren't in the owner's text", async () => {
  claudeScript = [
    toolUse("t1", "append_to_file", { path: "memory.md", text: "- card 4111 1111 1111 1111", summary: "x" }),
    finalText("nope"),
  ];
  await run("remember my visa");
  assert.equal(githubWrites.length, 0);
  assert.match(claudeCalls[1].messages.at(-1).content[0].content, /card number/);
});

test("caps writes at 3 per text", async () => {
  claudeScript = [
    { stop_reason: "tool_use", content: [1, 2, 3, 4].map((n) => ({ type: "tool_use", id: `t${n}`, name: "append_to_file", input: { path: "memory.md", text: `- ${n}`, summary: "x" } })) },
    finalText("ok"),
  ];
  await run("spam");
  assert.equal(githubWrites.length, 3);
});

test("stops after 6 Claude calls so a loop can't run up the bill", async () => {
  claudeScript = Array.from({ length: 10 }, (_, i) => toolUse(`t${i}`, "list_folder", { path: "" }));
  await run("loop forever");
  assert.equal(claudeCalls.length, 6);
  assert.match(sent[0], /step limit/);
});

test("if Claude is down, the owner gets a friendly error and nothing is written", async () => {
  globalThis.fetch = ((orig) => async (url, init) => {
    if (String(url).includes("anthropic")) return new Response("overloaded", { status: 529 });
    return orig(url, init);
  })(globalThis.fetch);
  await run("add something");
  assert.equal(githubWrites.length, 0);
  assert.match(sent[0], /nothing was saved/);
});

test("emoji and accents survive the trip to GitHub", async () => {
  claudeScript = [toolUse("t1", "append_to_file", { path: "memory.md", text: "- Café crème 💜", summary: "x" }), finalText("ok")];
  await run("add it");
  assert.ok(mayaRepo()["memory.md"].endsWith("- Café crème 💜\n"));
});

// ---------- config loader ----------

test("the live settings file and every example load cleanly", () => {
  for (const settings of [liveSettings, personalSettings, starterSettings, shopSettings]) assert.doesNotThrow(() => loadConfig(settings));
});

test("the loaded config is frozen, so nothing can change it at runtime", () => {
  assert.throws(() => { cfg.limits.maxWritesPerMessage = 99; });
  assert.throws(() => { cfg.protectedPaths.folders.length = 0; });
  assert.equal(cfg.limits.maxWritesPerMessage, 3);
});

test(".github/ and the agent's code folder are always protected", () => {
  assert.deepEqual(cfg.protectedPaths.folders, [".github/", "agent/"]);
  assert.ok(loadConfig(starterSettings).protectedPaths.folders.includes(".github/"));
});

test("a config can lower limits but never raise them", () => {
  assert.equal(shopCfg.limits.maxWritesPerMessage, 1);
  assert.throws(() => loadConfig({ ...personalSettings, limits: { maxWritesPerMessage: 50 } }), /can't be above 3/);
  assert.throws(() => loadConfig({ ...personalSettings, limits: { maxModelCallsPerMessage: 0 } }), /whole number above 0/);
  assert.throws(() => loadConfig({ ...personalSettings, limits: { unlimitedMode: 1 } }), /isn't a known limit/);
  assert.deepEqual({ ...cfg.limits }, { ...MAX_LIMITS });
});

test("a config with a key or password in it refuses to load", () => {
  const leaky = { ...personalSettings, personality: ["Friendly.", "password: hunter2"] };
  assert.throws(() => loadConfig(leaky), /looks like a password/);
  const keyInRepo = { ...personalSettings, notes: { ...personalSettings.notes, description: "ghp_abcdefghijklmnopqrstuvwxyz123456" } };
  assert.throws(() => loadConfig(keyInRepo), /GitHub token/);
});

test("mistakes are all listed at once with plain fixes", () => {
  const broken = {
    ...personalSettings,
    owner: { ...personalSettings.owner, timeZone: "Denver", telegramUserId: "@maya" },
    notes: { ...personalSettings.notes, repoName: "" },
  };
  let message = "";
  try { loadConfig(broken); } catch (err) { message = err.message; }
  assert.match(message, /owner\.timeZone "Denver" isn't a real time zone/);
  assert.match(message, /owner\.telegramUserId must be your numeric Telegram ID/);
  assert.match(message, /notes\.repoName is required/);
});

// ---------- unit checks ----------

test("secret detector: catches real secrets, ignores normal life notes", () => {
  assert.equal(findSecret("ghp_abcdefghijklmnopqrstuvwxyz123456"), "a GitHub token");
  assert.equal(findSecret("123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw1"), "a Telegram bot token");
  assert.equal(findSecret("my ssn 123-45-6789"), "a Social Security number");
  assert.equal(findSecret("password: hunter2"), "a password");
  assert.equal(findSecret("routing number 053000219"), "an account or routing number");
  assert.equal(findSecret("4111-1111-1111-1111"), "a card number");
  for (const ok of [
    "Dinner at 7pm on 2026-11-05, call 704-555-1234",
    "Budget $1,250.00 for December",
    "Ordered 3 lattes and paid $14.75",
    "Journal: today was a lot, but I passed C949!",
  ]) assert.equal(findSecret(ok), null, ok);
});

test("path cleaner handles normal paths and rejects tricks", () => {
  assert.equal(cleanPath("./Journal/Entries/"), "Journal/Entries");
  assert.equal(cleanPath(""), "");
  assert.throws(() => cleanPath("/etc/passwd"));
  assert.throws(() => cleanPath("a\\b.md"));
  assert.throws(() => cleanPath(".obsidian/x.md"));
  assert.equal(checkWritablePath("Goals/2027.md", cfg.protectedPaths), "Goals/2027.md");
});

test("owner check only accepts the exact numeric ID", () => {
  assert.equal(isOwner({ from: { id: 111 } }, cfg), true);
  assert.equal(isOwner({ from: { id: 1111 } }, cfg), false);
  assert.equal(isOwner({}, cfg), false);
});

test("today's date uses the owner's time zone", () => {
  assert.equal(todayIn("America/New_York", new Date("2026-11-04T04:59:00Z")), "2026-11-03");
  assert.equal(todayIn("America/New_York", new Date("2026-11-04T05:01:00Z")), "2026-11-04");
  assert.equal(todayIn("America/Chicago", new Date("2026-11-04T05:30:00Z")), "2026-11-03");
});

test("a config with no personality still gets a neutral voice", () => {
  const { personality, ...rest } = personalSettings;
  const plain = loadConfig(rest);
  assert.match(systemPrompt(plain, "2026-11-04"), /- Friendly, clear and brief\./);
});
