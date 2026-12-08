# A key leaked. What now? (5-minute runbook)

**Rule:** revoke first, figure out how it happened second. A leaked key gets abused in minutes, not days.
"Leaked" means pasted in a chat, a file, a repo, a screenshot, an email, or anywhere but Cloudflare's secrets store.

| Key | Kill it | Make a new one and store it |
|---|---|---|
| **Claude API key** (can spend money) | https://platform.claude.com → API Keys → find `tether` → **Delete** | Create Key → `npx wrangler secret put ANTHROPIC_API_KEY` |
| **Telegram bot token** (can impersonate your bot) | Telegram → @BotFather → `/revoke` → pick your bot. The old token dies instantly | BotFather gives a new one → `npx wrangler secret put TELEGRAM_BOT_TOKEN` → `npm run set-webhook` |
| **GitHub token** (can edit your notes repo) | GitHub → Settings → Developer settings → Fine-grained tokens → `tether` → **Delete** | Generate a new one (same settings as SETUP Step 4) → `npx wrangler secret put GITHUB_TOKEN` |
| **Webhook secret** (lets someone fake Telegram) | `npm run make-secret` for a new one | `npx wrangler secret put TELEGRAM_WEBHOOK_SECRET` → `npm run set-webhook` with the new one |
| **Cloudflare login** (laptop session) | `npx wrangler logout`, then change your Cloudflare password and turn on 2FA | `npx wrangler login` again |

## After revoking
1. **Claude key:** check your usage page for spending you didn't do. With prepaid credit and auto-reload off, the most anyone could burn is what's left of your balance.
2. **GitHub token:** look at the notes repo's recent commits for anything you or the agent didn't make. Any change can be reverted.
3. **If it got into a git commit:** deleting the line isn't enough, because git history keeps it. The key is dead once revoked, so that's what matters. Then clean the history.
4. Text your agent `/start` to confirm it still works with the new key.

## Emergency off switch
Cloudflare dashboard → Workers → your worker → Settings → **Delete** (or just delete the Claude key). The agent stops instantly.
