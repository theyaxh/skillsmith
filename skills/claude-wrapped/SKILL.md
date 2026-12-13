---
name: claude-wrapped
description: Makes the user's Claude Wrapped 2026, a Spotify Wrapped style story of their year in Claude Code (prompts, busiest hours, late nights, top projects, streaks, the bill at API prices, their prompter type), and opens it in the browser with shareable cards. Reads only local Claude Code logs; nothing is uploaded. Use it whenever someone asks for their Claude Wrapped, Claude Code wrapped, year in review, yearly recap, "my 2026 in Claude Code", usage stats as a story, or types /claude-wrapped, even if they don't say "wrapped".
---

# Claude Wrapped

Build the user's year in Claude Code and open it as a story in their browser.

Everything happens on their machine. `stats.js` reads their local Claude Code logs. `open.mjs` packs the result into the part of a link after `#`, which browsers never send to the server, so the site only ever plays it back in the browser. Neither script needs packages or the network.

## Steps

1. **Count the year.** Run:

   ```bash
   node scripts/stats.js
   ```

   It reads `~/.claude` (or `CLAUDE_CONFIG_DIR`) and writes `stats.json` (numbers only) and `private.json` (their name, top words, project names, first prompt, short prompt snippets) to `<tmp>/claude-wrapped`. The year runs from 1 January 2026 to now. Add `--year 2027` only if they ask for another year.

   If it says no Claude Code data was found, tell them, and stop. If they have fewer than 10 prompts this year, tell them there isn't enough history for a Wrapped yet, and stop.

2. **Show a short preview.** From `stats.json` and `private.json`, give three or four lines: prompts sent, longest streak, busiest hour, top project. No tables.

3. **Ask once, together:**
   - The story includes private bits by default: their first name, top projects, most used words, their first prompt and a few short prompt snippets. These stay in the link and the browser; they're never uploaded. Keep them in, or leave them out?
   - Any project names they'd rather not show? Name them and what to show instead (for example a client name shown as "client work").

   If they've already said, don't ask again.

4. **Open it.** Run:

   ```bash
   node scripts/open.mjs
   ```

   - Leaving private bits out: add `--no-private`.
   - Renaming projects: add `--rename '{"real/name":"shown name"}'` with the exact project names from `private.json`.

   It opens the story in their default browser. If it can't open a browser, it prints the path of a small `open.html` file: give them that path to open themselves.

5. **Tell them how to use it,** in one or two lines: tap or press → to go forward, tap the left edge to go back, hold to pause. Some slides and the last screen have a Share button that saves a card image or opens their apps.

## Notes

- Don't paste the link or the contents of `private.json` into the chat unless they ask. The link holds their stats.
- The swears slide is opt-in inside the story: it asks before showing the count, and never names a word.
- Re-running is safe: it overwrites the files in `<tmp>/claude-wrapped`.
- To point at a different copy of the site (for testing), pass `--site <url>` to `open.mjs`.
