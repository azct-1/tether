// config.js — reads agent.config.js, checks it, and fills in defaults.
//
// Why a loader instead of using the settings object directly:
// - Mistakes (a typo'd time zone, a missing repo name) stop the agent at startup with a clear
//   list of problems, instead of failing halfway through someone's text.
// - Safety can't be configured away: limits can only go DOWN, `.github/` and the agent's own
//   code folder are always protected, and a config containing a key or password is refused.
// - The result is frozen, so nothing at runtime can change it.

import userConfig from "../agent.config.js";
import { MAX_LIMITS, ALWAYS_PROTECTED_FOLDERS, cleanPath, findSecret } from "./safety.js";

// The exact placeholder the starter config ships with. Allowed so a fresh copy still loads
// (and tests run), but isOwner() matches nobody while it's there.
export const TELEGRAM_ID_PLACEHOLDER = "REPLACE_WITH_YOUR_TELEGRAM_USER_ID";

const DEFAULT_MODEL = "claude-haiku-5-5";
const GITHUB_NAME = /^[A-Za-z0-9_.-]+$/;

// Validates a raw settings object and returns a clean, frozen config. Throws one Error that
// lists EVERY problem found, so a person can fix them all in one pass.
export function loadConfig(raw) {
  const problems = [];
  const need = (value, label) => {
    if (typeof value !== "string" || !value.trim()) problems.push(`${label} is required (text).`);
    return typeof value === "string" ? value.trim() : "";
  };
  const textList = (value, label) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some((v) => typeof v !== "string" || !v.trim())) {
      problems.push(`${label} must be a list of text lines.`);
      return [];
    }
    return value.map((v) => v.trim());
  };

  if (!raw || typeof raw !== "object") throw new Error("agent.config.js must export a settings object.");

  // 0. Secrets never belong in settings. Checked first so the message is clear.
  const secret = findSecret(JSON.stringify(raw));
  if (secret) problems.push(`The settings contain what looks like ${secret}. Remove it: keys go in Cloudflare secrets only.`);

  const agent = raw.agent || {};
  const owner = raw.owner || {};
  const notes = raw.notes || {};

  // 1. The agent and its owner.
  const agentName = need(agent.name, "agent.name");
  const greeting = need(agent.greeting, "agent.greeting");
  const ownerName = need(owner.name, "owner.name");
  const telegramUserId = String(owner.telegramUserId ?? "").trim();
  if (!/^\d+$/.test(telegramUserId) && telegramUserId !== TELEGRAM_ID_PLACEHOLDER) {
    problems.push("owner.telegramUserId must be your numeric Telegram ID (digits only).");
  }
  const timeZone = need(owner.timeZone, "owner.timeZone");
  if (timeZone) {
    try {
      new Intl.DateTimeFormat("en-CA", { timeZone });
    } catch {
      problems.push(`owner.timeZone "${timeZone}" isn't a real time zone (try "America/New_York").`);
    }
  }
  const place = typeof owner.place === "string" ? owner.place.trim() : "";

  // 2. Voice.
  const personality = textList(raw.personality, "personality");
  if (raw.personality !== undefined && personality.length === 0 && Array.isArray(raw.personality)) {
    problems.push("personality needs at least one line (or remove it to use a neutral voice).");
  }

  // 3. The notes repo.
  const repoOwner = need(notes.repoOwner, "notes.repoOwner");
  const repoName = need(notes.repoName, "notes.repoName");
  for (const [label, v] of [["notes.repoOwner", repoOwner], ["notes.repoName", repoName]]) {
    if (v && !GITHUB_NAME.test(v)) problems.push(`${label} can only use letters, numbers, - _ and .`);
  }
  const branch = typeof notes.branch === "string" && notes.branch.trim() ? notes.branch.trim() : "main";
  const description = need(notes.description, "notes.description");
  const map = need(notes.map, "notes.map");
  const writingRules = textList(notes.writingRules, "notes.writingRules");

  // 4. Protected paths: the config's own list + the always-protected ones + the agent's code.
  const protectedFiles = [];
  const protectedFolders = [...ALWAYS_PROTECTED_FOLDERS];
  for (const f of textList(notes.protectedFiles, "notes.protectedFiles")) {
    try { protectedFiles.push(cleanPath(f)); } catch { problems.push(`notes.protectedFiles has a bad path: "${f}".`); }
  }
  const folders = textList(notes.protectedFolders, "notes.protectedFolders");
  if (typeof notes.agentCodeFolder === "string" && notes.agentCodeFolder.trim()) folders.push(notes.agentCodeFolder);
  for (const f of folders) {
    try {
      const clean = cleanPath(f);
      if (!clean) throw new Error("empty");
      const withSlash = `${clean}/`;
      if (!protectedFolders.includes(withSlash)) protectedFolders.push(withSlash);
    } catch {
      problems.push(`Protected folder has a bad path: "${f}".`);
    }
  }

  // 5. Cost: model and limits (limits may only go DOWN from MAX_LIMITS).
  const model = raw.model === undefined ? DEFAULT_MODEL : String(raw.model).trim();
  if (!model.startsWith("claude-")) problems.push(`model "${model}" doesn't look like a Claude model name.`);
  const limits = { ...MAX_LIMITS };
  for (const [key, value] of Object.entries(raw.limits || {})) {
    if (!(key in MAX_LIMITS)) { problems.push(`limits.${key} isn't a known limit.`); continue; }
    if (!Number.isInteger(value) || value < 1) { problems.push(`limits.${key} must be a whole number above 0.`); continue; }
    if (value > MAX_LIMITS[key]) { problems.push(`limits.${key} can't be above ${MAX_LIMITS[key]} (safety cap).`); continue; }
    limits[key] = value;
  }

  if (problems.length) {
    throw new Error(`agent.config.js needs fixing:\n- ${problems.join("\n- ")}`);
  }

  return deepFreeze({
    agent: { name: agentName, greeting },
    owner: { name: ownerName, telegramUserId, timeZone, place },
    personality,
    notes: { repoOwner, repoName, branch, description, map, writingRules },
    protectedPaths: { files: protectedFiles, folders: protectedFolders },
    model,
    limits,
  });
}

function deepFreeze(obj) {
  for (const value of Object.values(obj)) if (value && typeof value === "object") deepFreeze(value);
  return Object.freeze(obj);
}

// The live config, loaded once on first use. Loading lazily (not at import time) means a broken
// config shows up as a clear error in the Worker logs instead of a failed deploy with no context.
let cached;
export function getConfig() {
  if (!cached) cached = loadConfig(userConfig);
  return cached;
}
