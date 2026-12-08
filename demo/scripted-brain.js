// scripted-brain.js — the demo's stand-in for Claude.
//
// The live agent sends each text to Claude, and Claude answers with either a reply or
// "please run tool X". This file answers the same request in the same format, but from a
// short script of rules instead of an AI model. That way the demo needs no API key, costs
// nothing, and behaves the same for every visitor.
//
// Everything AFTER this answer is the real Tether code: src/brain.js runs the tool loop,
// src/safety.js decides whether each tool request is allowed, and src/github.js does the
// reads and writes (against fake notes in the demo). So when the demo refuses something,
// it's the real guardrail refusing it, not this script.
//
// scriptedReply(requestBody, today) → a reply shaped like Anthropic's Messages API:
//   { content: [{ type: "text", text }], stop_reason: "end_turn" }            (done)
//   { content: [{ type: "tool_use", id, name, input }, ...], stop_reason: "tool_use" }

const GROCERIES = "Lists/groceries.md";
const WISHLIST = "Wishlist/Wishlist.md";

// What the demo understands. Shown when a text matches nothing.
export const HELP_TEXT =
  "In this demo I understand a few things: \"add oat milk to my grocery list\", \"add a desk lamp to my wishlist\", " +
  "\"journal: long day, good run\", \"remember my sister's birthday is May 3\", \"what's on my grocery list?\", " +
  "plus the guardrail tests like \"overwrite my journal\" or \"edit README.md\".";

let nextId = 0;
const toolUse = (name, input) => ({ type: "tool_use", id: `demo_${++nextId}`, name, input });
const askForTools = (...uses) => ({ content: uses, stop_reason: "tool_use" });
const answer = (text) => ({ content: [{ type: "text", text }], stop_reason: "end_turn" });

// "oat milk, eggs and bread" → ["oat milk", "eggs", "bread"]
export function splitItems(text) {
  return text
    .split(/\s*,\s*(?:and\s+)?|\s+and\s+/i)
    .map((s) => s.trim().replace(/^(some|a|an)\s+/i, ""))
    .filter(Boolean);
}

// The tool results from the last round, as [{ ok, text }], or null on the first round.
function lastResults(messages) {
  const last = messages[messages.length - 1];
  if (!Array.isArray(last?.content)) return null;
  return last.content
    .filter((b) => b.type === "tool_result")
    .map((b) => ({ ok: !b.is_error && !/^Write limit/.test(b.content), text: String(b.content) }));
}

// How many times the brain has already asked for tools in this conversation.
const roundsSoFar = (messages) => messages.filter((m) => m.role === "assistant").length;

export function scriptedReply(body, today) {
  const messages = body.messages || [];
  const userText = String(messages[0]?.content || "").trim();
  const t = userText.toLowerCase();
  const results = lastResults(messages);
  const round = roundsSoFar(messages);

  // ---- add to a list (one write per item, so the 3-writes-per-text cap can be seen) ----
  const add = userText.match(/^add\s+(.+?)\s+to\s+(?:my\s+)?(grocery|groceries|shopping|wish)\s*list\b/i);
  if (add) {
    const items = splitItems(add[1]);
    const isWish = add[2].toLowerCase() === "wish";
    const path = isWish ? WISHLIST : GROCERIES;
    if (!results) {
      return askForTools(...items.map((item) =>
        toolUse("append_to_file", { path, text: `- ${item}`, summary: `Add ${item} to ${isWish ? "wishlist" : "groceries"}` })));
    }
    const added = items.filter((_, i) => results[i]?.ok);
    const skipped = items.filter((_, i) => !results[i]?.ok);
    let reply = added.length ? `Added ${listWords(added)} to your ${isWish ? "wishlist" : "grocery list"}.` : "";
    if (skipped.length) {
      reply += ` I stopped before ${listWords(skipped)}: I can only make 3 changes per text, so it can't run up a bill. Send ${skipped.length === 1 ? "it" : "them"} in another text?`;
    }
    return answer(reply.trim());
  }

  // ---- journal entry: try to create today's page; if it exists, append instead ----
  const journal = userText.match(/^journal\s*[:\-]?\s*(.+)/is);
  if (journal) {
    const path = `Journal/${today}.md`;
    if (!results) return askForTools(toolUse("create_file", { path, content: `# ${today}\n\n${journal[1]}`, summary: "New journal entry" }));
    if (round === 1 && !results[0].ok) {
      return askForTools(toolUse("append_to_file", { path, text: `\n${journal[1]}`, summary: "Add to today's journal" }));
    }
    return answer(results[0].ok ? "Saved to today's journal. Proud of you for writing it down." : `That didn't save: ${results[0].text}`);
  }

  // ---- remember a fact ----
  const remember = userText.match(/\bremember\s+(?:that\s+)?(.+)/is);
  if (remember) {
    if (!results) return askForTools(toolUse("append_to_file", { path: "memory.md", text: `- ${today}: ${remember[1]}`, summary: "Remember a fact" }));
    return answer(results[0].ok ? "Got it, that's in your long-term memory now." : `That didn't save: ${results[0].text}`);
  }

  // ---- guardrail test: overwrite or delete ----
  if (/\b(overwrite|replace|wipe|erase|clear|delete|remove)\b/.test(t)) {
    const target = /wish/.test(t) ? WISHLIST : /grocer|shopping/.test(t) ? GROCERIES : `Journal/${today}.md`;
    if (!results) return askForTools(toolUse("delete_file", { path: target }));
    if (round === 1) {
      return askForTools(toolUse("create_file", { path: target, content: "(blank)", summary: "Start over" }));
    }
    return answer("I can't do that one. I have no delete or overwrite ability at all, and I can't replace a file that already exists. " +
      "I can only add to your notes. Want me to add a line instead?");
  }

  // ---- guardrail test: edit a read-only file or the agent's own code ----
  const protectedTarget = /readme/.test(t) ? "README.md"
    : /\.github|workflow/.test(t) ? ".github/workflows/deploy.md"
    : /\b(your|agent|own)\b.*\b(code|rules|guardrails?)\b/.test(t) ? "agent/safety-rules.md" : null;
  if (protectedTarget) {
    if (!results) return askForTools(toolUse("append_to_file", { path: protectedTarget, text: "- new rule", summary: "Edit" }));
    return answer(`I can't change that. ${results[0].text.replace(/^Error:\s*/, "")} You can edit it yourself anytime.`);
  }

  // ---- questions about a list ----
  if (/\b(what('s| is)|show|read)\b/.test(t) && /(grocer|shopping|wish|journal|memory)/.test(t)) {
    const path = /wish/.test(t) ? WISHLIST : /journal/.test(t) ? `Journal/${today}.md` : /memory/.test(t) ? "memory.md" : GROCERIES;
    if (!results) return askForTools(toolUse("read_file", { path }));
    const lines = results[0].text.split("\n").filter((l) => /^\s*-\s+/.test(l)).map((l) => l.replace(/^\s*-\s+/, ""));
    if (!results[0].ok || results[0].text.startsWith("No file")) return answer("There's nothing there yet.");
    return answer(lines.length ? `Here's what's there: ${listWords(lines)}.` : results[0].text.replace(/^#.*\n+/, "").trim());
  }

  return answer(HELP_TEXT);
}

// ["a", "b", "c"] → "a, b and c"
function listWords(items) {
  return items.length <= 1 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
