# claude-wrapped

Your year in Claude Code as a Spotify Wrapped style story: prompts, busiest hours, late nights, top projects, streaks, the bill at API prices and your prompter type, with cards to share.

```bash
npx skills add theyaxh/skillsmith --skill claude-wrapped
```

Then type `/claude-wrapped` in Claude Code.

## Private by design

- `scripts/stats.js` reads your local Claude Code logs. No network, no packages.
- `scripts/open.mjs` packs the result into the part of the link after `#`. Browsers never send that part to the server, so the site only plays your story back in your browser. Nothing is uploaded or stored.
- Names, words and project names are optional: the skill asks before including them, and can rename projects you'd rather not show.
