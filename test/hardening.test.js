// hardening.test.js — regression tests for the gaps found while attacking the agent's own
// guardrails (see "Debugging log" in README.md). Each test fails on the code before the fix.
// Run with: npm test

import { test } from "node:test";
import assert from "node:assert/strict";
import { findSecret, checkWritablePath } from "../src/safety.js";
import { appendToFile, readFile } from "../src/github.js";

const protectedPaths = {
  files: ["CLAUDE.md"],
  folders: [".github/", "Projects/Agent-Code/"],
};
const blocked = (path) => assert.throws(() => checkWritablePath(path, protectedPaths), /read-only|off limits/);

// ---------- 1. Different capitalization can't dodge the read-only list ----------

test("a read-only file is protected however it is capitalized", () => {
  blocked("CLAUDE.md");
  blocked("claude.md");
  blocked("Claude.MD");
});

test("a protected folder is protected however it is capitalized", () => {
  blocked("Projects/Agent-Code/src/x.md");
  blocked("projects/agent-code/x.md");
  blocked(".github/workflows/x.md");
});

test("ordinary notes are still writable", () => {
  assert.equal(checkWritablePath("Journal/2026-12-08.md", protectedPaths), "Journal/2026-12-08.md");
  assert.equal(checkWritablePath("Projects/Other/notes.md", protectedPaths), "Projects/Other/notes.md");
});

// ---------- 2. The secret scanner: gaps and false alarms ----------

test("catches secrets typed in less obvious ways", () => {
  const caught = [
    "my ssn is 123456789",
    "SSN 123 45 6789",
    "my password was hunter2",
    "sk-proj-abcdEFGH_1234-ijklMNOP5678",
    "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghij",
    "my pin is 4821",
    "card 4111 1111 1111 1111", // non-breaking spaces
    "sk-ant-​api03abcdefghijkl", // invisible zero-width character in the middle
    "ghp_" + "a".repeat(10) + "​" + "b".repeat(15),
    "SSN １２３-４５-６７８９", // full-width digits
  ];
  for (const text of caught) assert.ok(findSecret(text), `should have caught: ${JSON.stringify(text)}`);
});

test("doesn't refuse ordinary notes that only look similar", () => {
  const fine = [
    "Save the map pin: Rooftop 210",
    "the pin is on the left side of the map",
    "call me at 704-555-0142",
    "ticket for 2026-12-08 at 7:30",
    "pinned the post to my board",
    "ask-me-anything session notes",
    "task-based planning for the week of 12/8",
  ];
  for (const text of fine) assert.equal(findSecret(text), null, `false alarm on: ${JSON.stringify(text)}`);
});

// ---------- 3. An append can never replace a note with a blank one ----------

const gh = { token: "t", owner: "o", repo: "r", branch: "main" };
function fakeGitHub(getResponse) {
  const puts = [];
  globalThis.fetch = async (_url, init = {}) => {
    if (!init.method || init.method === "GET") return new Response(JSON.stringify(getResponse), { status: 200 });
    puts.push(JSON.parse(init.body));
    return new Response("{}", { status: 200 });
  };
  return puts;
}

test("a big file that comes back with empty content is refused, not overwritten", async () => {
  const puts = fakeGitHub({ type: "file", content: "", encoding: "none", size: 2_500_000, sha: "abc" });
  await assert.rejects(() => appendToFile(gh, "Journal/big.md", "- new line", "msg"), /too big/);
  assert.equal(puts.length, 0, "nothing may be written");
});

test("a genuinely empty file can still be read and appended to", async () => {
  const puts = fakeGitHub({ type: "file", content: "", encoding: "base64", size: 0, sha: "abc" });
  assert.deepEqual(await readFile(gh, "Journal/new.md"), { text: "", sha: "abc" });
  await appendToFile(gh, "Journal/new.md", "- first line", "msg");
  assert.equal(Buffer.from(puts[0].content, "base64").toString(), "\n- first line\n");
});
