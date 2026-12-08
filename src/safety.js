// safety.js — the agent's guardrails. Every check here runs in code, not in the prompt,
// so the AI model can't talk its way past them. None of these rules can be loosened from
// agent.config.js: the config can only ADD protected paths or LOWER the limits below.

// ---------- 1. Who is allowed to talk to the agent ----------

// Telegram signs each webhook call with the secret we gave it when registering the webhook.
// Anyone who finds the Worker URL but doesn't know the secret gets ignored.
export function isFromTelegram(request, env) {
  const got = request.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
  return Boolean(env.TELEGRAM_WEBHOOK_SECRET) && timingSafeEqual(got, env.TELEGRAM_WEBHOOK_SECRET);
}

// Even a genuine Telegram message is ignored unless it comes from the owner's Telegram user ID
// in agent.config.js. While that ID is still the placeholder, nobody matches (fails closed).
export function isOwner(message, cfg) {
  const id = cfg.owner.telegramUserId;
  if (!/^\d+$/.test(id)) return false;
  return Boolean(message?.from?.id) && String(message.from.id) === id;
}

// Compares two strings without leaking (through timing) how many characters matched.
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- 2. Where the agent is allowed to write ----------

// Always protected, whatever the config says:
// - .github/  → workflow files could run code with the repo's permissions
// The config adds its own protected files and folders, plus the agent's own code folder
// (so it can never rewrite its own guardrails). See src/config.js.
export const ALWAYS_PROTECTED_FOLDERS = [".github/"];

// Turns whatever path the model gives into a clean repo path, or throws.
export function cleanPath(raw) {
  if (typeof raw !== "string") throw new Error("Path must be text.");
  const p = raw.trim().replace(/^\.\/+/, "").replace(/\/+$/, "");
  if (p === "" || p === ".") return "";
  if (p.startsWith("/") || p.includes("\\")) throw new Error("Use a path relative to the repo root.");
  const parts = p.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") throw new Error("That path isn't allowed.");
    if (part.startsWith(".") && part !== ".github") throw new Error("Hidden files are off limits.");
  }
  return parts.join("/");
}

// `protectedPaths` = { files: [...], folders: [...] } built by src/config.js.
export function checkWritablePath(raw, protectedPaths) {
  const p = cleanPath(raw);
  if (!p) throw new Error("A file path is required.");
  if (!p.toLowerCase().endsWith(".md")) throw new Error("The agent only writes Markdown (.md) notes.");
  // Compare in lowercase. Git on Windows and macOS treats "claude.md" and "CLAUDE.md" as the
  // SAME file, so a different-case spelling must not slip past the read-only list.
  const lower = p.toLowerCase();
  if (protectedPaths.files.some((f) => f.toLowerCase() === lower)) {
    throw new Error(`${p} is read-only for the agent. The owner edits it.`);
  }
  for (const folder of protectedPaths.folders) {
    const f = folder.toLowerCase();
    if (lower === f.slice(0, -1) || lower.startsWith(f)) throw new Error(`${folder} is off limits for the agent.`);
  }
  return p;
}

// ---------- 3. No secrets in the repo (or sent to the AI) ----------

const SECRET_PATTERNS = [
  { name: "an Anthropic API key", re: /sk-ant-[A-Za-z0-9_-]{10,}/ },
  // Newer API keys contain hyphens and underscores (sk-proj-...), so allow those too.
  { name: "an API key", re: /\bsk-[A-Za-z0-9_-]{20,}/ },
  { name: "a GitHub token", re: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/ },
  { name: "a Telegram bot token", re: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/ },
  { name: "an AWS key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "a private key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "a login token", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]*|\bBearer\s+[A-Za-z0-9._~+/-]{20,}/ },
  // Dashes or spaces between the groups, or a bare 9 digits right after the words "SSN" / "social security".
  { name: "a Social Security number", re: /\b\d{3}[- ]\d{2}[- ]\d{4}\b|\b(ssn|social security( number)?)\b\D{0,12}\d{9}\b/i },
  // "was" and "are" count too ("my password was hunter2").
  { name: "a password", re: /\b(password|passcode|passwd|pwd)\s*(is|was|are|:|=)\s*\S+/i },
  // A PIN is the word "pin" followed by 4-8 digits. Plain "pin: Rooftop 210" (a map pin) is fine.
  { name: "a PIN", re: /\bpin( code)?\s*(is|was|:|=)\s*\d{4,8}\b/i },
  { name: "an account or routing number", re: /\b(account|acct|routing)\s*(number|no\.?|#)?\s*(is|:|=)?\s*\d{6,}/i },
];

// Makes sneaky formatting look like plain text before scanning: non-breaking spaces become
// normal spaces, full-width digits become normal digits, and invisible zero-width characters
// (which some websites add when you copy text) are removed.
function normalizeForScan(text) {
  return text.normalize("NFKC").replace(/[\u200B-\u200D\u2060\uFEFF\u00AD]/g, "");
}

// Returns a description of the first secret-looking thing found, or null if clean.
export function findSecret(rawText) {
  if (typeof rawText !== "string") return null;
  const text = normalizeForScan(rawText);
  for (const { name, re } of SECRET_PATTERNS) if (re.test(text)) return name;
  // Card numbers: 13–19 digits (spaces/dashes allowed) that pass the Luhn checksum.
  const candidates = text.match(/\b(?:\d[ -]?){12,18}\d\b/g) || [];
  for (const c of candidates) {
    const digits = c.replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) return "a card number";
  }
  // Long bare digit runs (12+) look like account numbers.
  if (/\b\d{12,}\b/.test(text)) return "a long account-style number";
  return null;
}

function luhnValid(digits) {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = Number(digits[i]);
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

// ---------- 4. Spending guards ----------

// The CEILING for every cost cap. agent.config.js may set lower numbers, never higher ones
// (src/config.js refuses to start if a config tries).
export const MAX_LIMITS = Object.freeze({
  maxModelCallsPerMessage: 6,  // stops a runaway tool loop from burning tokens
  maxWritesPerMessage: 3,      // one text can't spray changes across the repo
  maxOutputTokens: 1024,       // caps each reply's length (output tokens cost the most)
  maxFileCharsToRead: 8000,    // keeps prompts tiny and far under Haiku's 100K price cliff
  maxIncomingChars: 4000,      // ignores giant pasted messages
});
