// agent.config.js — THE one file you change to make Tether yours.
// This copy is a blank starter: replace every REPLACE / "your-..." value.
//
// Everything about WHO the agent works for lives here: its name, your name, your time zone,
// how it talks, which GitHub repo holds your notes, and how you like notes written.
// Everything about SAFETY lives in src/safety.js and src/config.js and cannot be loosened
// from this file: no deleting, no overwriting, no secrets, no buying/sending/booking,
// and hard caps on how much each text can cost.
//
// After editing, run `npm run check-config` to catch mistakes, then `npm test`, then deploy
// (docs/SETUP.md walks through the keys). Two filled-in fictional examples live in examples/.
//
// Nothing in this file is a secret, and the loader refuses to start if a key or password
// ends up in here. Keys go in Cloudflare's secrets store only.

export default {
  agent: {
    name: "Atlas", // anything you like
    greeting: 'Hi! I\'m Atlas. Text me things to save, like "add Q3 planning to my ideas."',
  },

  owner: {
    name: "Your Name",
    telegramUserId: "REPLACE_WITH_YOUR_TELEGRAM_USER_ID", // digits only, from `npm run find-my-id`
    timeZone: "America/Chicago", // https://en.wikipedia.org/wiki/List_of_tz_database_time_zones
    place: "", // optional, e.g. "Austin, TX"
  },

  personality: [
    "Friendly, clear and brief.",
  ],

  notes: {
    repoOwner: "your-github-username",
    repoName: "your-notes-repo", // keep it private
    branch: "main",
    description: "a private GitHub repo of Markdown notes",
    map: "Inbox/ (quick captures), Projects/ (one file per project), Ideas/, Journal/.",
    writingRules: [
      'Quick captures go in Inbox/inbox.md as "- {today}: ...".',
      "Journal entries go in Journal/{today}.md.",
    ],
    protectedFiles: [], // e.g. ["README.md"] to make a file read-only for the agent
    protectedFolders: [],
    agentCodeFolder: "", // set this if the agent's code lives inside the notes repo
  },

  model: "claude-haiku-5-5",
  limits: {},
};
