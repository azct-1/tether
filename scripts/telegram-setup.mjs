// telegram-setup.mjs — one-time Telegram helpers. Run on your laptop.
//
//   npm run find-my-id    → shows your numeric Telegram user ID (text your bot "hi" first)
//   npm run make-secret   → prints a random webhook secret to paste into Cloudflare
//   npm run set-webhook   → tells Telegram to forward your texts to your Worker
//
// Why prompts instead of command-line arguments: anything typed as an argument gets saved
// in your terminal history. Pasting the bot token into a prompt doesn't.

import { createInterface } from "node:readline/promises";
import { randomBytes } from "node:crypto";

const mode = process.argv[2];
const rl = createInterface({ input: process.stdin, output: process.stdout });

async function ask(q) {
  return (await rl.question(q)).trim();
}

async function telegram(token, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(`Telegram said: ${data.description}`);
  return data.result;
}

try {
  if (mode === "make-secret") {
    // 32 random bytes → 64 letters/numbers. Telegram allows A-Z, a-z, 0-9, _ and -.
    console.log(`\nYour webhook secret (copy it, you'll paste it twice):\n\n${randomBytes(32).toString("hex")}\n`);
  } else if (mode === "find-my-id") {
    const token = await ask("Paste your bot token from BotFather: ");
    const me = await telegram(token, "getMe");
    console.log(`\nBot found: @${me.username}`);
    const updates = await telegram(token, "getUpdates");
    const senders = new Map();
    for (const u of updates) if (u.message?.from) senders.set(u.message.from.id, u.message.from.first_name);
    if (senders.size === 0) {
      console.log(`No messages yet. Open Telegram, text @${me.username} "hi", then run this again.`);
    } else {
      for (const [id, name] of senders) console.log(`From ${name}: your user ID is ${id}`);
      console.log("Put that number in agent.config.js as owner.telegramUserId.");
    }
  } else if (mode === "set-webhook") {
    const token = await ask("Paste your bot token from BotFather: ");
    const workerUrl = (await ask("Paste your Worker URL (like https://<worker-name>.yourname.workers.dev): ")).replace(/\/+$/, "");
    const secret = await ask("Paste the webhook secret you saved in Cloudflare: ");
    if (!workerUrl.startsWith("https://")) throw new Error("The Worker URL must start with https://");
    await telegram(token, "setWebhook", {
      url: `${workerUrl}/telegram`,
      secret_token: secret,
      allowed_updates: ["message"], // the agent only needs plain messages
      drop_pending_updates: true,   // ignore anything texted before the agent was live
    });
    const info = await telegram(token, "getWebhookInfo");
    console.log(`\nWebhook set to ${info.url}. Text your bot to try it!`);
  } else {
    console.log("Use one of: npm run find-my-id | npm run make-secret | npm run set-webhook");
  }
} catch (err) {
  console.error(`\n${err.message}`);
  process.exitCode = 1;
} finally {
  rl.close();
}
