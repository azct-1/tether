# Setting up your own Tether (about 45 minutes, one time)

You'll make four keys, store them in Cloudflare's encrypted secrets store, and point a Telegram bot at your agent.
**None of the four keys ever goes in a file, a chat, or a repo.** If one ends up somewhere by accident, follow [REVOKE-A-KEY.md](REVOKE-A-KEY.md).

**Cost:** Telegram, Cloudflare (free plan) and GitHub are free. The Claude API is the only thing that costs money, and it's prepaid, so it can't charge more than the credit you load.

---

## Step 1: Claude API key with a hard spending cap

1. Sign up at https://platform.claude.com with a personal email.
2. Open **Billing** and buy a small amount of credit ($5 is plenty to start).
3. Make sure **auto-reload is OFF**. That is your real spending cap: when the credits run out, calls stop instead of billing you.
4. If Settings shows a monthly **Limits** option, set it to the same small number.
5. **API Keys** → **Create Key**, name it `tether`, copy it, and keep that tab open for Step 5.
6. Check the current price of the model named in `agent.config.js` on Anthropic's pricing page. A typical note-taking text is a few thousand tokens, so it should cost a fraction of a cent.

## Step 2: Make the Telegram bot

1. Install Telegram and open a chat with **@BotFather** (blue checkmark).
2. Send `/newbot`, pick a name, then a username ending in `bot`.
3. BotFather replies with a **token** (looks like `123456789:AA...`). Treat it like a password.
4. Open your new bot and text it **hi** (needed for the next step).

## Step 3: Install and find your Telegram ID

In a terminal, inside this folder:

```
npm install
npm run find-my-id
```

Paste the bot token when asked. It prints your numeric user ID. Put it in `agent.config.js` as `owner.telegramUserId`.
An ID isn't a secret. It's the lock that makes the agent ignore everyone but you.
Then run `npm run check-config`. It should say your settings look good, with no placeholder warning.

## Step 4: GitHub token, limited to your notes repo only

1. GitHub → your avatar → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**.
2. Name it `tether`. Expiration: **90 days** (a key that expires on its own is safer).
3. Repository access: **Only select repositories** → your private notes repo.
4. Repository permissions → **Contents: Read and write**. Leave everything else at No access.
5. Generate it, copy it, and keep the tab open.

Honest note: GitHub's "Contents: write" permission technically allows deleting files. The agent's code has no delete function at all (a test proves it never sends a DELETE request), and the token only works on one repo, so the worst case stays contained. Every change is a normal commit you can undo.

## Step 5: Deploy to Cloudflare and store the secrets

1. Sign up free at https://dash.cloudflare.com/sign-up. **Don't add a payment method** and stay on the Workers Free plan. If it hits a limit, it returns errors instead of billing you.
2. Run:

```
npx wrangler login
npx wrangler deploy
```

`deploy` prints your Worker URL (like `https://tether.<you>.workers.dev`). Copy it. Until the secrets exist, the agent refuses everything, on purpose.

3. Make a webhook secret: `npm run make-secret` (copy what it prints).
4. Store all four secrets. Run each command, then paste the value when it asks:

```
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put GITHUB_TOKEN
```

Typing the value into the prompt (not on the command line) keeps it out of your terminal history.

## Step 6: Connect Telegram to your Worker

```
npm run set-webhook
```

Paste the bot token, the Worker URL, and the same webhook secret from step 5.3. Then close the tabs that show your keys.

## Step 7: Test from your phone

1. `/start` shows your greeting.
2. Text something to save. The agent replies with what it added and a GitHub link.
3. Text `my password is test123`. It refuses and tells you to delete the message (proves the secret guard is live).
4. Optional: ask a friend to text the bot. They should get no reply at all.

Something off? Cloudflare dashboard → Workers → your worker → **Logs** shows errors (never your keys).

## Good to know
- Telegram bot chats are not end-to-end encrypted. Think twice before texting very private things.
- To update the code later: `npm test` (all tests must pass), then `npx wrangler deploy`.
- To change who the agent is or how it talks, edit only `agent.config.js`, then `npm run check-config`, `npm test` and deploy.
