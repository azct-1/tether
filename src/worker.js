// worker.js — the agent's front door. Cloudflare runs this whenever Telegram forwards a text.
//
// Flow:  phone → Telegram → POST /telegram (this file) → brain.js (Claude + tools) → GitHub
//                                                       ↘ reply back on Telegram
//
// Who the agent is comes from agent.config.js (loaded by src/config.js). Secrets come only from
// `env` (Cloudflare's encrypted secrets store). A voice or SMS door later would call the same
// think() function: channels are swappable, the brain isn't.

import { isFromTelegram, isOwner, findSecret } from "./safety.js";
import { think, linksFor } from "./brain.js";
import { getConfig } from "./config.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cfg = getConfig(); // a broken config throws here, and the error shows in Cloudflare's logs

    if (request.method === "GET" && url.pathname === "/") {
      return new Response(`${cfg.agent.name} is awake.`, { status: 200 });
    }

    if (request.method === "POST" && url.pathname === "/telegram") {
      // Not signed with our webhook secret → not Telegram → refuse without doing any work.
      if (!isFromTelegram(request, env)) return new Response("Forbidden", { status: 403 });
      const update = await request.json().catch(() => null);
      await handleTelegramUpdate(update, env, new Date(), cfg);
      // Always answer 200 to Telegram, even after errors. Otherwise Telegram re-sends
      // the same message and the agent could make the same change twice.
      return new Response("ok", { status: 200 });
    }

    return new Response("Not found", { status: 404 });
  },
};

// `cfg` defaults to the live config; tests pass their own to prove one codebase serves anyone.
export async function handleTelegramUpdate(update, env, now = new Date(), cfg = getConfig()) {
  const message = update?.message;
  if (!message?.text) return; // stickers, photos, edits, etc. are ignored for now

  // Strangers who find the bot get total silence (no reply, no AI call, no cost).
  if (!isOwner(message, cfg)) return;

  const chatId = message.chat.id;
  const text = message.text.trim();

  if (text === "/start") {
    await sendTelegram(env, chatId, cfg.agent.greeting);
    return;
  }

  if (text.length > cfg.limits.maxIncomingChars) {
    await sendTelegram(env, chatId, "That's a long one! Can you split it into a couple of shorter texts?");
    return;
  }

  // Checked BEFORE calling Claude, so a pasted secret never leaves Cloudflare.
  const secret = findSecret(text);
  if (secret) {
    await sendTelegram(env, chatId, `Hold up, that looks like ${secret}. I didn't save it or send it anywhere. Delete that message from this chat, and if it's a real key or password, change it.`);
    return;
  }

  await sendChatAction(env, chatId);

  try {
    const { text: reply, changed } = await think(env, cfg, text, now);
    const links = linksFor(env, cfg, changed);
    const full = links.length ? `${reply}\n\n${links.join("\n")}` : reply;
    await sendTelegram(env, chatId, full);
  } catch (err) {
    console.error(`${cfg.agent.name} error:`, err?.message || err); // shows in Cloudflare logs, never in GitHub
    await sendTelegram(env, chatId, "Ugh, something broke on my end and nothing was saved. Try again in a minute? If it keeps happening, check the Worker logs.");
  }
}

async function sendTelegram(env, chatId, text) {
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: text.slice(0, 4000), disable_web_page_preview: true }),
  });
}

async function sendChatAction(env, chatId) {
  // Shows "typing…" on the phone while the agent thinks. Purely cosmetic; failures don't matter.
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendChatAction`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, action: "typing" }),
  }).catch(() => {});
}
