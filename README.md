# Tether

[![tests](https://github.com/azct-1/tether/actions/workflows/tests.yml/badge.svg)](https://github.com/azct-1/tether/actions/workflows/tests.yml)
![runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-2fd17a)
![runs on](https://img.shields.io/badge/runs%20on-Cloudflare%20Workers%20(free)-f38020)

A text-message notes agent anyone can make their own. Text it from your phone and it files things into your private notes (ideas, to-dos, journal entries, supplier issues, whatever your notes are for), and it answers questions about what's in them.

**One codebase, any owner.** Everything about *who* the agent works for lives in one settings file, `agent.config.js`: its name, your name and time zone, how it talks, which GitHub repo holds your notes, and how you like notes written. Everything about *safety* is locked in code, and no settings file can loosen it.

`examples/` has two fictional owners built from the exact same code: **Wren**, a personal life-notes agent, and **Juniper**, the shop notebook for a coffee shop.

## Try it

**[Open the demo](https://azct-1.github.io/tether/demo/)** (free, nothing to install, no sign-in)

**How to use it:** Type a message the way you'd text the agent, like "add oat milk to my grocery list," and watch it file the note. Then try "my password is 1234" or "overwrite my journal" to see the guardrails refuse.

Demo mode: scripted responses, fake notes, no AI or accounts. The page runs Tether's **real** message handler and guardrails (`src/worker.js`, `src/safety.js`, `src/brain.js`, `src/github.js`) in the browser. Only the outside world is swapped out ([`demo/fake-world.js`](demo/fake-world.js)): a short script stands in for Claude, and Wren's notes live in memory. The "Behind the scenes" tab shows each step the brain asked for and what the code decided. The page's security policy blocks all network requests, so it can't reach a real service even by mistake.

```
Phone (Telegram) ──► Telegram servers ──► Cloudflare Worker  /telegram
                                              │  worker.js  : front door (is this really Telegram? is it the owner?)
                                              │  config.js  : loads and checks agent.config.js
                                              │  safety.js  : guardrails, all enforced in code
                                              │  brain.js   : Claude + a tool loop, prompt built from the config
                                              │  github.js  : list / read / create / append (no delete)
                                              ▼
                                   GitHub: the owner's private notes repo
```

## Highlights

- **A real agent loop.** Claude plans and asks for tools; the code decides whether each request is allowed, runs it, and feeds the result back, up to a fixed number of steps.
- **Guardrails live in code, not in the prompt.** The model can be wrong or tricked, so every rule that matters is enforced where it can't be talked out of it.
- **Append and create only.** There is no delete or overwrite function anywhere, and a test fails if the agent ever sends a DELETE request.
- **Secrets never travel.** Texts containing keys, passwords, SSNs or card numbers are refused *before* they reach Claude or GitHub.
- **Spending caps in code.** At most 6 model calls and 3 writes per text, and a config can only lower those numbers.
- **Owner only, fails closed.** A signed Telegram header plus the owner's numeric ID. Until the ID is set, the agent ignores everyone.
- **52 tests, no network, no keys.** Fake Telegram, Claude and GitHub, so the suite runs in under a second. 10 of them check that the live demo does what its how-to text promises.
- **Zero runtime dependencies.** The only package is Wrangler, the deploy tool.

## Debugging log

I attacked my own guardrails to see what slipped through. Three real problems turned up. Each has a test in `test/hardening.test.js` that fails on the old code and passes on the fix.

### 1. A different capitalization dodged the read-only list

- **Symptom:** with `CLAUDE.md` set read-only, the agent refused to write `CLAUDE.md` but accepted `claude.md` and `Claude.MD`. The same trick worked on a protected folder (`projects/agent-code/x.md`).
- **Cause:** the check compared paths with an exact string match. GitHub treats the two spellings as different files, but Git on Windows and macOS treats them as the same one, so a synced copy could end up with the protected file changed.
- **Fix:** compare paths in lowercase for both files and folders.
- **Test:** `a read-only file is protected however it is capitalized`, and the same for folders.

### 2. The secret scanner had gaps and false alarms

- **Symptom:** it missed `my ssn is 123456789`, `SSN 123 45 6789`, `my password was hunter2`, a newer `sk-proj-...` key, a JWT, and a card number typed with non-breaking spaces. A key with an invisible zero-width character inside it got through too. In the other direction, it refused harmless notes like `map pin: Rooftop 210`.
- **Cause:** patterns only covered the most common shapes. The PIN pattern matched the bare word "pin", and the scanner read the raw text without cleaning up hidden formatting first.
- **Fix:** normalize the text first (Unicode NFKC, then strip zero-width characters), add the missing shapes, and make the PIN rule require 4 to 8 digits after the word.
- **Test:** `catches secrets typed in less obvious ways` and `doesn't refuse ordinary notes that only look similar`.
- **Trade-off I kept:** a plain 12+ digit number like an order ID is still refused. Wrongly refusing a note is cheaper than saving an account number.

### 3. An append could replace a big note with one line

- **Symptom:** I made the fake GitHub return a file with empty content, which is what GitHub's docs describe for the `object` media type on files over 1 MB. The agent then "appended" by writing back a file that held only the new line, erasing everything else.
- **Cause:** the reader treated empty content as an empty file instead of "I couldn't read this."
- **Fix:** if GitHub doesn't label the content as base64 but reports a size, refuse and leave the file alone.
- **Test:** `a big file that comes back with empty content is refused, not overwritten` (plus one proving a genuinely empty file still works).
- **Honest note:** GitHub's docs don't say exactly what the default response is for files over 1 MB, so I couldn't confirm this happens live. I fixed it because the cost of being wrong is losing someone's notes.

## Design choices

- **Settings separate from code.** A new owner never edits `src/`, so they can't accidentally weaken a guardrail, and code updates never wipe anyone's settings.
- **Brain separate from channel.** A voice or SMS door would call the same `think()` function. Nothing else changes.
- **`sha` on appends.** GitHub rejects a write if the file changed since the agent read it, so it re-reads and retries instead of overwriting someone's edit.
- **Always answer 200 to Telegram.** Otherwise Telegram resends the same text and the agent could make the same change twice.
- **Fail closed.** No owner ID, a wrong webhook secret or a broken config all mean silence, never a guess.
- **Tests use fictional owners only,** so nobody's real details live in the test suite.

## One text, start to finish

1. Telegram POSTs the text to the Worker with a secret header only Telegram and the Worker know. Wrong or missing header: 403, zero cost.
2. The sender's numeric Telegram ID is checked against the config. Anyone else gets silence and no AI call.
3. The text is scanned for secrets **before** it goes to Claude.
4. Claude gets the text, a system prompt built from the config (voice, today's date in the owner's time zone, folder map, writing rules, fixed hard rules) and four tool definitions.
5. Claude replies with text (done) or "please run tool X." The Worker runs the tool **only if it passes the checks**: allowed path, Markdown only, no secrets, under the write cap. The result goes back to Claude, up to the call cap.
6. The Worker texts back Claude's answer plus GitHub links to anything that changed.

## Security: what no settings file can change

- **Append and create only.** No delete or overwrite anywhere.
- **No secrets** in texts or in anything the model tries to write. A settings file containing one refuses to load.
- **Owner only,** and failing closed.
- **Always read-only:** `.github/` and the agent's own code folder, so it can never rewrite its own guardrails.
- **Cost ceilings** (`MAX_LIMITS` in `safety.js`): 6 model calls and 3 writes per text, 1,024 output tokens per call, file reads cut at 8K characters. A config can set lower numbers, never higher ones.
- **No buying, sending, booking, trading or moving money.** Those abilities don't exist in the code.

## Make it yours

1. Open `agent.config.js` and fill in the name, voice, time zone, notes repo, folder map and writing rules. Every field is explained in the file.
2. `npm run check-config` lists anything wrong and prints the exact instructions your agent will get.
3. Follow [docs/SETUP.md](docs/SETUP.md) for the keys, then `npm test` and `npx wrangler deploy`.

| Change in `agent.config.js` | Example |
|---|---|
| Name and greeting | Wren 🌿 vs. Juniper, "the shop's notebook" |
| Voice | "close friend, a little fun" vs. "sharp shift manager" |
| Owner, time zone, place | Maya in Denver vs. Jordan in Austin |
| Notes repo and folder map | Journal/, Goals/, Wishlist/ vs. Daily-Log/, Menu/, Suppliers/ |
| Writing rules (`{today}` = today's date) | Journal in first person vs. one Daily-Log file per day |
| Read-only files and folders | `README.md` vs. `Policies/` |
| Model and cost caps (lower only) | 3 writes per text vs. 1 |

## Files

| File | What it does |
|---|---|
| `agent.config.js` | **The one file you change.** Who the agent is and works for |
| `examples/` | Blank starter plus two fictional owners (Wren, Juniper) on the same code |
| `src/config.js` | Loads, checks and freezes the settings |
| `src/worker.js` | HTTP entry point and Telegram handling |
| `src/brain.js` | System prompt, tool definitions, agent loop |
| `src/safety.js` | Auth, path rules, secret scanner, cost ceilings |
| `src/github.js` | GitHub Contents API calls |
| `scripts/` | `check-config` and the Telegram helpers (find my ID, make secret, set webhook) |
| `test/tether.test.js` | 35 behavior tests with fake Telegram, Claude and GitHub |
| `test/hardening.test.js` | 7 regression tests for the problems in the debugging log |
| `test/demo.test.js` | 10 tests that run the demo's fake world through the real handler |
| `demo/` | The "try it" page: `index.html`, `app.js`, the scripted brain and the fake world |
| `docs/SETUP.md` | Step-by-step keys and deploy |
| `docs/REVOKE-A-KEY.md` | What to do if a key leaks |
| `wrangler.toml` | Cloudflare deploy settings (no secrets, nothing personal) |

## Commands

- `npm test`: run all tests (do this before every deploy)
- `npm run check-config`: check your settings and read your agent's instructions
- `npx wrangler dev`: run locally (needs a `.dev.vars` file, which is git-ignored)
- `npx wrangler deploy`: ship it

## What I'd add next

- **Duplicate-text protection.** Remember Telegram's update IDs so a retried delivery can't save a note twice.
- **A voice or SMS door** that calls the same `think()`.
- **More tools,** such as reading a whole folder summary, each with its own safety check.

## Tech

JavaScript (ES modules), Cloudflare Workers, Telegram Bot API, Claude API, GitHub REST API, Node test runner, GitHub Actions
