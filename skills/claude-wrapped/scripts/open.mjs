#!/usr/bin/env node
// Claude Wrapped: packs the stats written by stats.js into a link and opens the story.
//
//   node open.mjs [--in <dir>] [--no-private] [--rename <json>] [--site <url>] [--no-open]
//
// The stats travel in the part of the link after "#". Browsers never send that part to
// the server, so the site never receives them: the story is put together in the browser.
// Nothing is uploaded. No packages needed.
//
// --in        folder stats.js wrote to (default: <tmp>/claude-wrapped)
// --no-private  leave out names, words, project names, first prompt and snippets
// --rename    JSON object of project names to show differently, e.g. '{"client/acme":"side project"}'
// --site      where the story lives (default below)
// --no-open   print the link file instead of opening the browser

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { execFile } from 'node:child_process'

const SITE = 'https://claude-wrapped-26.vercel.app'

const args = process.argv.slice(2)
const has = (n) => args.includes('--' + n)
const arg = (n, d) => {
  const i = args.indexOf('--' + n)
  return i >= 0 && args[i + 1] ? args[i + 1] : d
}

const IN = arg('in', path.join(os.tmpdir(), 'claude-wrapped'))
const site = arg('site', SITE).replace(/\/+$/, '')
const read = (f) => JSON.parse(fs.readFileSync(path.join(IN, f), 'utf8'))

let S
try {
  S = read('stats.json')
} catch {
  console.error(`No stats in ${IN}. Run stats.js first.`)
  process.exit(1)
}
let P = {}
if (!has('no-private')) {
  try { P = read('private.json') } catch {}
}
let RN = {}
try { RN = JSON.parse(arg('rename', '{}')) } catch { console.error('--rename must be a JSON object; ignoring it.') }
const nm = (n) => RN[n] ?? n

// Only what the story shows. Keep in step with recap() in the site's vite.config.js.
function shape() {
  const t = S.totals, tm = S.time
  return {
    name: P.name || null,
    year: S.year,
    prompts: t.prompts, sessions: t.sessions, daysActive: t.daysActive, activeHours: t.activeHours, projects: t.projects,
    hours: tm.hours, peakHour: tm.peakHour, lateNight: tm.lateNightPrompts, earlyBird: tm.earlyBirdPrompts,
    streak: tm.longestStreakDays,
    tokens: S.tokens?.total, prs: S.code?.prsOpened,
    top: (P.topProjects || []).slice(0, 5).map((p) => ({ name: nm(p.name), prompts: p.prompts, share: p.shareOfPrompts, days: p.daysWorked, sessions: p.sessions })),
    first: P.firstPrompt || null,
    words: (P.topWords || []).slice(0, 12),
    swears: [],
    files: (P.mostEditedFiles || []).slice(0, 5),
    snippets: (P.snippets || []).slice(0, 30).map((x) => (typeof x === 'string' ? x.slice(0, 120) : x)),
    typos: [],
    months: (S.months || []).map((m) => ({ month: m.month, prompts: m.prompts })),
    busiestMonth: tm.busiestMonth, busiestDay: tm.busiestDays?.[0], longestBreak: tm.longestBreakDays,
    replyMedian: tm.medianReplySeconds,
    code: S.code ? { added: S.code.linesAdded, removed: S.code.linesRemoved, files: S.code.filesEdited, commits: S.code.gitCommits, deploys: S.code.deploys, langs: S.code.languages?.slice(0, 4) } : null,
    tokenParts: S.tokens ? { output: S.tokens.output, cacheRead: S.tokens.cacheRead, cacheWrite: S.tokens.cacheWrite, input: S.tokens.input, cost: S.tokens.costUSD } : null,
    tools: (S.tools?.top || []).slice(0, 6),
    mcp: [],
    swearTotal: S.swears?.total || 0, angriest: S.swears?.angriestDay || null,
    vibes: S.vibes || {},
    marathon: S.sessions?.marathon || null,
    topModel: S.models?.list?.[0]?.model || null,
  }
}

const json = JSON.stringify(shape())
const packed = zlib.deflateRawSync(Buffer.from(json), { level: 9 }).toString('base64url')
const url = `${site}/play#d=${packed}`

// The link can be too long for the system's open command (Windows cuts it off), so it goes
// into a tiny local page that forwards to it, and that page is what gets opened.
fs.mkdirSync(IN, { recursive: true })
const page = path.join(IN, 'open.html')
fs.writeFileSync(
  page,
  `<!doctype html><meta charset="utf-8"><title>Claude Wrapped</title>` +
    `<script>location.replace(${JSON.stringify(url)})</script>` +
    `<p style="font:16px system-ui;padding:2rem">Opening your Claude Wrapped&hellip; <a href=${JSON.stringify(url)}>Click here</a> if nothing happens.</p>`
)

console.log(`Packed ${(json.length / 1024).toFixed(1)} KB of stats into a ${(url.length / 1024).toFixed(1)} KB link${has('no-private') ? ' (no private details)' : ''}.`)

if (has('no-open')) {
  console.log(`Open this file in a browser: ${page}`)
} else {
  const done = (e) => {
    if (e) console.log(`Couldn't open the browser. Open this file instead: ${page}`)
    else console.log('Opened your Claude Wrapped in the browser.')
  }
  if (process.platform === 'win32') execFile('cmd', ['/c', 'start', '', page], done)
  else if (process.platform === 'darwin') execFile('open', [page], done)
  else execFile('xdg-open', [page], done)
}
