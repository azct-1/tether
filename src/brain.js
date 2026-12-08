// brain.js — the agent's thinking loop.
// Claude reads the owner's text, decides which tools to use, and we run those tools here.
// The model never touches GitHub directly: it can only ASK for a tool, and this code decides
// whether that request passes the safety checks before anything happens.
//
// Who the agent is (name, owner, voice, notes repo, writing rules) comes from the config
// (agent.config.js via src/config.js). The HARD RULES section of the prompt and every check
// in runTool() are fixed here, so no config can change them.

import { cleanPath, checkWritablePath, findSecret } from "./safety.js";
import { listFolder, readFile, createFile, appendToFile, fileLink } from "./github.js";

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";

// Today's date as YYYY-MM-DD in the owner's time zone (en-CA happens to format that way).
export function todayIn(timeZone, now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(now);
}

// Builds the system prompt from the config. `{today}` in writing rules becomes today's date.
export function systemPrompt(cfg, today) {
  const { agent, owner, notes } = cfg;
  const where = owner.place ? `${owner.place} time` : owner.timeZone;
  const voice = cfg.personality.length ? cfg.personality : ["Friendly, clear and brief."];
  const rules = notes.writingRules.map((r) => r.replaceAll("{today}", today));
  const bullets = (lines) => lines.map((l) => `- ${l}`).join("\n");

  return `You are ${agent.name}, ${owner.name}'s personal agent. ${owner.name} texts you from a phone on Telegram.
Today is ${today} (${where}).

VOICE:
${bullets(voice)}
- Texts are read on a phone, so keep replies to a few lines. No markdown headers or tables.

YOUR JOB RIGHT NOW: add things to ${owner.name}'s notes (${notes.description}) and answer questions about what's in them.
Notes map (top level): ${notes.map}

HOW TO ADD THINGS:
- Look before you write: use list_folder and read_file to find the right file and match its style. Prefer appending to an existing file over creating a new one.
${rules.length ? `${bullets(rules)}\n` : ""}- Dates are always YYYY-MM-DD.
- Write only what ${owner.name} said. Don't invent details.
- After writing, say in one or two lines what you added and where.

HARD RULES (code also enforces these, so don't try to work around them):
- You can't delete or overwrite anything. You can only create new files or append.
- Never write passwords, API keys, tokens, SSNs, card or account numbers.
- You can't buy, send, book, share, trade, or move money. If asked for errands, reports, or anything outside the notes, say that's not something you can do yet.
- If you're not sure what ${owner.name} meant or which file, ask instead of guessing.`;
}

export const TOOLS = [
  {
    name: "list_folder",
    description: "List files and subfolders in a notes folder. Use \"\" for the repo root.",
    input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "read_file",
    description: "Read a Markdown file from the notes (long files are cut off).",
    input_schema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  {
    name: "append_to_file",
    description: "Add text to the END of an existing Markdown file. Nothing already there changes.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
        text: { type: "string", description: "Exact Markdown to add." },
        summary: { type: "string", description: "Short commit message, e.g. 'Add sushi spot to Wishlist'." },
      },
      required: ["path", "text", "summary"],
    },
  },
  {
    name: "create_file",
    description: "Create a NEW Markdown file. Fails if the file already exists.",
    input_schema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        summary: { type: "string", description: "Short commit message." },
      },
      required: ["path", "content", "summary"],
    },
  },
];

// Everything github.js needs to reach the notes repo: the token (a secret, from env) plus
// the repo's location (not secret, from the config).
export function repoAccess(env, cfg) {
  return {
    token: env.GITHUB_TOKEN,
    owner: cfg.notes.repoOwner,
    repo: cfg.notes.repoName,
    branch: cfg.notes.branch,
  };
}

// Runs one tool the model asked for. Every write goes through the safety checks first.
// Returns { result, changed } where changed is a repo path if a file was written.
async function runTool(gh, cfg, name, input, state) {
  switch (name) {
    case "list_folder": {
      const items = await listFolder(gh, cleanPath(input.path ?? ""));
      return { result: items.join("\n") || "(empty folder)" };
    }
    case "read_file": {
      const path = cleanPath(input.path);
      const file = await readFile(gh, path);
      if (file === null) return { result: `No file at "${path}".` };
      const max = cfg.limits.maxFileCharsToRead;
      const text = file.text.length > max ? `${file.text.slice(0, max)}\n...[cut off]` : file.text;
      return { result: text };
    }
    case "append_to_file":
    case "create_file": {
      if (state.writes >= cfg.limits.maxWritesPerMessage) {
        return { result: `Write limit reached (${cfg.limits.maxWritesPerMessage} per message). Stop and say what's left.` };
      }
      const path = checkWritablePath(input.path, cfg.protectedPaths);
      const body = name === "append_to_file" ? input.text : input.content;
      if (typeof body !== "string" || !body.trim()) throw new Error("Nothing to write.");
      const secret = findSecret(body);
      if (secret) throw new Error(`Blocked: that looks like ${secret}. Secrets never go in the repo.`);
      const message = `${cfg.agent.name}: ${String(input.summary || "Notes update").slice(0, 72)}`;
      if (name === "append_to_file") await appendToFile(gh, path, body, message);
      else await createFile(gh, path, body, message);
      state.writes += 1;
      return { result: `Done: ${path}`, changed: path };
    }
    default:
      throw new Error(`Unknown tool ${name}.`);
  }
}

async function callClaude(env, cfg, messages, today) {
  const res = await fetch(ANTHROPIC_URL, {
    method: "POST",
    headers: {
      "x-api-key": env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: cfg.model,
      max_tokens: cfg.limits.maxOutputTokens,
      system: systemPrompt(cfg, today),
      tools: TOOLS,
      messages,
    }),
  });
  if (!res.ok) {
    // Don't echo the response body: error bodies can be long and we never want to leak headers.
    throw new Error(`Claude API error ${res.status}`);
  }
  return res.json();
}

// The main loop: ask Claude → run any tools it wants → hand back results → repeat until it answers.
export async function think(env, cfg, userText, now = new Date()) {
  const today = todayIn(cfg.owner.timeZone, now);
  const gh = repoAccess(env, cfg);
  const messages = [{ role: "user", content: userText }];
  const state = { writes: 0 };
  const changed = [];

  for (let call = 0; call < cfg.limits.maxModelCallsPerMessage; call++) {
    const reply = await callClaude(env, cfg, messages, today);
    const toolUses = (reply.content || []).filter((b) => b.type === "tool_use");

    if (reply.stop_reason !== "tool_use" || toolUses.length === 0) {
      const text = (reply.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
      return { text: text || "Done.", changed };
    }

    messages.push({ role: "assistant", content: reply.content });
    const results = [];
    for (const use of toolUses) {
      try {
        const { result, changed: path } = await runTool(gh, cfg, use.name, use.input || {}, state);
        if (path) changed.push(path);
        results.push({ type: "tool_result", tool_use_id: use.id, content: result });
      } catch (err) {
        results.push({ type: "tool_result", tool_use_id: use.id, content: String(err.message || err), is_error: true });
      }
    }
    messages.push({ role: "user", content: results });
  }

  return {
    text: "I hit my step limit on that one, so I stopped to save money. Try asking in a simpler way?",
    changed,
  };
}

export function linksFor(env, cfg, paths) {
  const gh = repoAccess(env, cfg);
  return [...new Set(paths)].map((p) => fileLink(gh, p));
}
