// starter.config.js — a blank template for setting up your own copy of this agent.
//
// How to use it:
//   1. Copy this file over agent.config.js (in the project's main folder) and fill in every REPLACE / "your-..." value.
//   2. Run `npm run check-config`. It lists anything that still needs fixing.
//   3. Follow docs/SETUP.md for the keys, then `npm test` and `npx wrangler deploy`.
//
// Only settings live here. Never put an API key, token or password in this file; the agent
// refuses to start if it finds one.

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
