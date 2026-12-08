// app.js — the "try it" page. It wires the page to Tether's REAL code:
//
//   src/worker.js  handleTelegramUpdate(): owner check, secret scan, then the brain
//   src/brain.js   the tool loop
//   src/safety.js  every guardrail (paths, secrets, write cap)
//   src/github.js  reads and appends, here against fake notes
//
// Only the outside world is fake (demo/fake-world.js): the AI is a script, the notes live
// in memory, and Telegram is this page. Nothing is saved; reloading starts over.
//
// Safety: every message and note is put on the page with textContent, never as HTML, so
// nothing a visitor types can run as code. The page's Content-Security-Policy blocks all
// network requests.

import { handleTelegramUpdate } from "../src/worker.js";
import { loadConfig } from "../src/config.js";
import { todayIn } from "../src/brain.js";
import { findSecret } from "../src/safety.js";
import personalSettings from "../examples/personal.config.js";
import { createWorld } from "./fake-world.js";

// The fictional owner from examples/, with a stand-in Telegram ID so the owner check passes.
const DEMO_ID = "1";
const cfg = loadConfig({ ...personalSettings, owner: { ...personalSettings.owner, telegramUserId: DEMO_ID } });
const env = { TELEGRAM_BOT_TOKEN: "demo", TELEGRAM_WEBHOOK_SECRET: "demo", ANTHROPIC_API_KEY: "demo", GITHUB_TOKEN: "demo" };
const today = todayIn(cfg.owner.timeZone);

const SUGGESTIONS = [
  "add oat milk to my grocery list",
  "journal: long day, good run",
  "what's on my grocery list?",
  "my password is 1234",
  "overwrite my journal",
  "edit README.md",
  "add apples, pears, plums and figs to my grocery list",
];
const LOG_LABELS = { brain: "Brain", ok: "Allowed", refused: "Refused", write: "Saved", check: "Checked" };
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};

let world;
let selectedFile = "Lists/groceries.md";
let changed = new Set();

// ---------- sending a text through the real handler ----------

async function send(text) {
  const box = $("box");
  box.value = "";
  setBusy(true);
  addBubble("me", text);
  const typing = addBubble("them typing", "Wren is typing");

  world.events.length = 0;
  const secret = findSecret(text);
  const steps = [{ kind: "check", text: "Owner check: passed (the message is from Maya)" },
    { kind: secret ? "refused" : "check",
      text: secret ? `Secret scan: blocked (looks like ${secret}). It never reached the AI or the notes.` : "Secret scan: clean" }];

  // A short pause per AI call so the steps are visible; the real thing takes about a second.
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("anthropic")) await new Promise((r) => setTimeout(r, 350));
    return world.fetch(url, init);
  };
  try {
    await handleTelegramUpdate({ message: { text, from: { id: Number(DEMO_ID) }, chat: { id: 1 } } }, env, new Date(), cfg);
  } catch (err) {
    world.events.push({ kind: "reply", text: `Demo error: ${err.message}` });
  }

  typing.remove();
  changed = new Set(world.events.filter((e) => e.kind === "write").map((e) => e.path));
  for (const e of world.events) if (e.kind === "reply") addReply(e.text);
  if (changed.size) selectedFile = [...changed].pop();
  renderLog([...steps, ...world.events.filter((e) => e.kind !== "reply")]);
  renderNotes();
  setBusy(false);
  box.focus({ preventScroll: true });
}

function setBusy(busy) {
  for (const node of document.querySelectorAll("#send input, #send button, #chips button")) node.disabled = busy;
}

// ---------- chat ----------

function addBubble(cls, text) {
  const li = el("li", `msg ${cls}`, text);
  $("messages").append(li);
  li.scrollIntoView({ block: "nearest" });
  return li;
}

// Tether ends a reply with GitHub links to anything it changed. In the demo those point at a
// fictional repo, so they become buttons that open the note here instead.
function addReply(full) {
  const links = full.match(/https:\/\/github\.com\/\S+/g) || [];
  const text = full.replace(/https:\/\/github\.com\/\S+/g, "").trim();
  const li = addBubble("them", text);
  for (const link of links) {
    const path = decodeURIComponent(link.split("/blob/")[1]?.split("/").slice(1).join("/") || "");
    if (!path) continue;
    const button = el("button", "open-note", `Open ${path}`);
    button.type = "button";
    button.addEventListener("click", () => { selectedFile = path; renderNotes(); show("p-notes"); });
    li.append(button);
  }
  li.scrollIntoView({ block: "nearest" });
}

// ---------- notes and log ----------

function renderNotes() {
  const list = $("files");
  list.replaceChildren();
  for (const path of Object.keys(world.files).sort()) {
    const button = el("button", "", path);
    button.type = "button";
    button.setAttribute("aria-current", String(path === selectedFile));
    if (changed.has(path)) button.append(el("span", "badge", "updated"));
    button.addEventListener("click", () => { selectedFile = path; renderNotes(); });
    const item = el("li");
    item.append(button);
    list.append(item);
  }
  $("file").textContent = world.files[selectedFile] ?? "";
}

function renderLog(steps) {
  const log = $("log");
  log.replaceChildren();
  for (const step of steps) {
    const li = el("li", step.kind);
    li.append(el("span", "tag", LOG_LABELS[step.kind] || step.kind), el("span", "", step.text));
    log.append(li);
  }
}

// ---------- tabs: on a phone all three are tabs; on a laptop Chat is always on the left ----------

const wide = matchMedia("(min-width: 860px)");
let current = "p-chat";

function show(id) {
  current = wide.matches && id === "p-chat" ? "p-notes" : id;
  for (const tab of document.querySelectorAll('[role="tab"]')) {
    const on = tab.getAttribute("aria-controls") === current;
    tab.setAttribute("aria-selected", String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  for (const panel of document.querySelectorAll('[role="tabpanel"]')) {
    panel.hidden = !(panel.id === current || (wide.matches && panel.id === "p-chat"));
  }
}

function setUpTabs() {
  const tabs = [...document.querySelectorAll('[role="tab"]')];
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => show(tab.getAttribute("aria-controls")));
    tab.addEventListener("keydown", (e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      const visible = tabs.filter((t) => t.offsetParent !== null);
      const next = visible[(visible.indexOf(tab) + step + visible.length) % visible.length];
      show(next.getAttribute("aria-controls"));
      next.focus();
    });
  });
  wide.addEventListener("change", () => show(current));
  show(wide.matches ? "p-notes" : "p-chat");
}

// ---------- start ----------

async function start() {
  world = createWorld(today);
  changed = new Set();
  selectedFile = "Lists/groceries.md";
  $("messages").replaceChildren();
  renderLog([{ kind: "check", text: "Send a text to see each step here." }]);
  renderNotes();
  globalThis.fetch = world.fetch;
  await handleTelegramUpdate({ message: { text: "/start", from: { id: Number(DEMO_ID) }, chat: { id: 1 } } }, env, new Date(), cfg);
  for (const e of world.events.splice(0)) if (e.kind === "reply") addReply(e.text);
}

$("send").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = $("box").value.trim();
  if (text) send(text);
});
for (const suggestion of SUGGESTIONS) {
  const chip = el("button", "chip", suggestion);
  chip.type = "button";
  chip.addEventListener("click", () => send(suggestion));
  $("chips").append(chip);
}
$("reset").addEventListener("click", start);
setUpTabs();
start();
