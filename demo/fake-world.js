// fake-world.js — everything outside Tether, faked for the demo.
//
// The live agent talks to three outside services over the internet: Telegram (texts),
// Anthropic (the AI) and GitHub (the notes). createWorld() returns a `fetch` function that
// answers those same requests from memory instead:
//
//   Telegram  → each reply is recorded so the page can show it as a chat bubble
//   Anthropic → answered by scripted-brain.js (rules, not AI)
//   GitHub    → a small in-memory notes repo for a fictional owner, Maya
//
// Any other address throws. The demo page's Content-Security-Policy also blocks all network
// requests, so even a bug couldn't reach a real service.
//
// Every step is pushed to `events` so the page can show "Behind the scenes":
//   { kind: "brain", text }  the brain asked for a tool
//   { kind: "ok" | "refused", text }  what the real code said about that request
//   { kind: "write", path }  a note was changed
//   { kind: "reply", text }  the text sent back to the phone

import { scriptedReply } from "./scripted-brain.js";

export const REPO = "maya-notes/life-notes";   // the fictional repo in examples/personal.config.js

// The fake notes a visitor starts with. `today` is the owner's date, so a journal page exists.
export function startingNotes(today) {
  return {
    "README.md": "# How my notes work\n\nWren adds to these. I edit this file myself.\n",
    "memory.md": "# Memory\n\n- 2026-10-24: My sister's favorite flowers are tulips.\n",
    [`Journal/${today}.md`]: `# ${today}\n\nCoffee with Sam, then a long walk by the creek.\n`,
    "Lists/groceries.md": "# Groceries\n\n- eggs\n- spinach\n",
    "Wishlist/Wishlist.md": "# Wishlist\n\n- Velvet pillows\n",
    "agent/README.md": "# Wren's code\n\nThe agent can't edit this folder.\n",
  };
}

// GitHub sends file content as base64; these handle emoji and accents like the real code does.
const toB64 = (text) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
const fromB64 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));

// A short fingerprint of a file's text. GitHub uses "sha" to reject writes to a file that
// changed since it was read; the fake does the same, so the real append logic is exercised.
function sha(text) {
  let h = 0;
  for (const ch of text) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h.toString(16);
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });

export function createWorld(today) {
  const files = startingNotes(today);
  const events = [];
  const say = (kind, details) => events.push({ kind, ...details });

  function describeTool(use) {
    const where = use.input?.path ? ` → ${use.input.path}` : "";
    return `${use.name}${where}`;
  }

  function github(path, method, body) {
    if (method === "GET") {
      if (path in files) {
        return json({ type: "file", encoding: "base64", content: toB64(files[path]), sha: sha(files[path]), size: files[path].length });
      }
      const prefix = path ? `${path}/` : "";
      const names = new Set();
      for (const p of Object.keys(files)) {
        if (!p.startsWith(prefix)) continue;
        const rest = p.slice(prefix.length);
        names.add(rest.includes("/") ? `dir:${rest.split("/")[0]}` : `file:${rest}`);
      }
      if (!names.size) return json({ message: "Not Found" }, 404);
      return json([...names].map((n) => ({ name: n.slice(n.indexOf(":") + 1), type: n.startsWith("dir:") ? "dir" : "file" })));
    }
    if (method === "PUT") {
      const exists = path in files;
      if (exists && body.sha !== sha(files[path])) return json({ message: "sha does not match" }, 409);
      if (!exists && body.sha) return json({ message: "Not Found" }, 404);
      files[path] = fromB64(body.content);
      say("write", { path, text: `GitHub (fake): saved ${path}` });
      return json({ content: { path } }, exists ? 200 : 201);
    }
    // There is no DELETE in Tether's code. If one ever arrived here, the demo would say so loudly.
    throw new Error(`The agent sent a ${method} request. Tether should never do that.`);
  }

  async function fakeFetch(url, init = {}) {
    url = String(url);
    const method = init.method || "GET";

    if (url.startsWith("https://api.telegram.org/")) {
      if (url.endsWith("/sendMessage")) say("reply", { text: JSON.parse(init.body).text });
      return json({ ok: true, result: true });
    }

    if (url === "https://api.anthropic.com/v1/messages") {
      const body = JSON.parse(init.body);
      // Report what the real code decided about the previous round of tool requests.
      const last = body.messages[body.messages.length - 1];
      if (Array.isArray(last.content)) {
        for (const r of last.content.filter((b) => b.type === "tool_result")) {
          const refused = r.is_error || /^Write limit/.test(r.content);
          say(refused ? "refused" : "ok", { text: `${refused ? "Code refused" : "Code allowed"}: ${String(r.content).split("\n")[0]}` });
        }
      }
      const reply = scriptedReply(body, today);
      for (const use of reply.content.filter((b) => b.type === "tool_use")) {
        say("brain", { text: `Brain asked for ${describeTool(use)}` });
      }
      return json(reply);
    }

    const gh = url.match(/^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/contents\/?([^?]*)/);
    if (gh && gh[1] === REPO) {
      return github(decodeURIComponent(gh[2] || ""), method, init.body ? JSON.parse(init.body) : null);
    }

    throw new Error(`Demo blocked a request to ${url}`);
  }

  return { files, events, fetch: fakeFetch };
}
