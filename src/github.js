// github.js — the only way the agent touches the notes repo.
// It can list folders, read files, create new files, and append to existing ones.
// There is deliberately no delete or overwrite function in this file.
//
// Every function takes `gh` = { token, owner, repo, branch } (built by repoAccess() in brain.js),
// so the same code works for anyone's repo.

const API = "https://api.github.com";

function headers(gh) {
  return {
    Authorization: `Bearer ${gh.token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "tether-agent", // GitHub rejects requests without a User-Agent
  };
}

function contentsUrl(gh, path) {
  const encoded = path.split("/").filter(Boolean).map(encodeURIComponent).join("/");
  return `${API}/repos/${gh.owner}/${gh.repo}/contents/${encoded}`;
}

export function fileLink(gh, path) {
  return `https://github.com/${gh.owner}/${gh.repo}/blob/${gh.branch}/${path}`;
}

// GitHub sends and receives file content as base64. These handle emoji and accents correctly.
function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
function fromBase64(b64) {
  const bin = atob(b64.replace(/\n/g, ""));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

async function getContents(gh, path) {
  const res = await fetch(`${contentsUrl(gh, path)}?ref=${encodeURIComponent(gh.branch)}`, {
    headers: headers(gh),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub read failed (${res.status}).`);
  return res.json();
}

export async function listFolder(gh, path) {
  const data = await getContents(gh, path);
  if (data === null) throw new Error(`No folder at "${path || "/"}".`);
  if (!Array.isArray(data)) throw new Error(`"${path}" is a file, not a folder.`);
  return data
    .filter((item) => !item.name.startsWith("."))
    .map((item) => (item.type === "dir" ? `${item.name}/` : item.name));
}

export async function readFile(gh, path) {
  const data = await getContents(gh, path);
  if (data === null) return null;
  if (Array.isArray(data)) throw new Error(`"${path}" is a folder, not a file.`);
  // GitHub can return an EMPTY body for files over 1 MB (encoding "none"). Treating that as a blank
  // file would make an append replace the whole note with just the new line, so refuse instead.
  if (data.encoding !== "base64" && (data.size > 0 || data.content)) {
    throw new Error(`"${path}" is too big for me to read safely, so I left it alone.`);
  }
  return { text: fromBase64(data.content || ""), sha: data.sha };
}

async function putFile(gh, path, text, message, sha) {
  const body = { message, content: toBase64(text), branch: gh.branch };
  if (sha) body.sha = sha; // sha = "I'm updating the version I just read"; GitHub rejects it if the file changed since
  return fetch(contentsUrl(gh, path), {
    method: "PUT",
    headers: { ...headers(gh), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function createFile(gh, path, content, message) {
  const existing = await getContents(gh, path);
  if (existing !== null) throw new Error(`"${path}" already exists. Append to it instead.`);
  const res = await putFile(gh, path, ensureTrailingNewline(content), message);
  if (!res.ok) throw new Error(`GitHub create failed (${res.status}).`);
}

export async function appendToFile(gh, path, addition, message) {
  // Two tries: if a sync (or the owner) changed the file between our read and write,
  // GitHub returns 409/422; we re-read and append again so nothing gets clobbered.
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await readFile(gh, path);
    if (current === null) throw new Error(`"${path}" doesn't exist. Create it instead.`);
    const updated = ensureTrailingNewline(current.text) + ensureTrailingNewline(addition);
    const res = await putFile(gh, path, updated, message, current.sha);
    if (res.ok) return;
    if (res.status !== 409 && res.status !== 422) throw new Error(`GitHub append failed (${res.status}).`);
  }
  throw new Error("The file kept changing while I was writing. Try again in a minute.");
}

function ensureTrailingNewline(s) {
  return s.endsWith("\n") ? s : `${s}\n`;
}
