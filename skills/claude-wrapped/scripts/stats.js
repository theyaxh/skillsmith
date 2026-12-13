#!/usr/bin/env node
// Claude Wrapped stats: reads your local Claude Code data and writes a small summary
// of counts for your yearly recap. It never sends anything anywhere and needs
// no packages.
//
//   node stats.js [--out <dir>] [--year <yyyy>] [--claude-dir <path>]
//
// Window: Jan 1 of --year (default 2026) at 00:00 local time, up to now, or up
// to Dec 31 23:59:59 if that year is already over.
//
// Writes two files into --out (default: <tmp>/claude-wrapped):
//   stats.json   numbers only: safe to put in a share link
//   private.json words, typos, file/project names, prompt snippets.
//                Stays on this machine unless the user opts in.

'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const readline = require('readline');

// ---------- args & window ----------
const args = process.argv.slice(2);
const arg = (name, def) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
};
const HOME = os.homedir();
const CLAUDE_DIR = arg('claude-dir', process.env.CLAUDE_CONFIG_DIR || path.join(HOME, '.claude'));
const OUT_DIR = arg('out', path.join(os.tmpdir(), 'claude-wrapped'));
const YEAR = Number(arg('year', 2026));
const WINDOW_START = new Date(YEAR, 0, 1, 0, 0, 0, 0).getTime();
const WINDOW_END = Math.min(Date.now(), new Date(YEAR + 1, 0, 1, 0, 0, 0, 0).getTime() - 1);
const inWindow = (ts) => ts >= WINDOW_START && ts <= WINDOW_END;

const ACTIVE_GAP_MS = 15 * 60 * 1000; // a pause longer than this ends a sitting
const PASTE_CHARS = 1500;             // longer prompts are mostly pastes: kept out of word stats

// ---------- small helpers ----------
const inc = (obj, key, n = 1) => { obj[key] = (obj[key] || 0) + n; };
const top = (obj, n, keyName = 'name', valName = 'count') =>
  Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => ({ [keyName]: k, [valName]: v }));
const sumVals = (obj) => Object.values(obj).reduce((a, b) => a + b, 0);
const pad = (n) => String(n).padStart(2, '0');
const localDate = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const localMonth = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
const readJSON = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const median = (arr) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

function walk(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

function projectName(cwd) {
  if (!cwd) return 'unknown';
  if (/scratch-workspaces|[\\/]Temp[\\/]|[\\/]tmp[\\/]/i.test(cwd)) return '(scratch)';
  // last two folders ("superkalam/base"), since one name alone is often generic
  const parts = cwd.replace(/[\\/]+$/, '').split(/[\\/]/).filter((p) => p && !/^[A-Za-z]:$/.test(p));
  return parts.slice(-2).join('/') || cwd;
}

// Tools the app calls for its own bookkeeping, not work Claude did for you.
const isHousekeeping = (name) => /^mcp__ccd_/.test(name) ||
  ['ToolSearch', 'TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'TaskOutput', 'TaskStop'].includes(name);
const isUuidish = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(s);

// The text a human actually typed, or null for tool results, notices and injected context.
const INJECTED = /^\s*(<(system-reminder|task-notification|local-command|command-|bash-|user-memory|ide_|pasted_content|side-sessions|ci-monitor)|Caveat: The messages below|This session is being continued from a previous conversation)/;
function humanText(d) {
  if (d.isMeta || d.isSidechain || d.isCompactSummary || d.isVisibleInTranscriptOnly) return null;
  if (d.turnOrigin && d.turnOrigin !== 'human') return null;
  if (d.promptSource === 'system') return null;
  const c = d.message && d.message.content;
  let parts = [];
  if (typeof c === 'string') parts = [c];
  else if (Array.isArray(c)) {
    for (const b of c) {
      if (!b || typeof b !== 'object') continue;
      if (b.type === 'tool_result') return null;
      if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
    }
  }
  const text = parts.filter((t) => !INJECTED.test(t)).join('\n').trim();
  return text || null;
}

// ---------- words ----------
// Common English, Hinglish fillers, and generic dev/design vocabulary. What's left
// after this is what makes your prompts sound like you.
const STOP = new Set((
  // english
  'a about above after again against all almost also always am an and any anything are around as at away back ' +
  'be because been before being below between both but by came can cannot could did do does doing done down during ' +
  'each either else even ever every everything few first for from further get gets getting give given go goes going ' +
  'gone gonna good got had has have having he her here hers him his how however i if in instead into is it its itself ' +
  'just keep kind know last least less let lets like likely little look looks lot lots made make makes making many may ' +
  'maybe me might mine more most much must my myself need needs never new next no nor not nothing now of off often ' +
  'ok okay old on once one only onto or other others our ours out over own part per perhaps please pls plz put quite ' +
  'rather really right said same saw say says see seem seems set she should show shown since so some something ' +
  'sometimes still such sure take than that thats the their theirs them then there these they thing things think ' +
  'this those though through thus till to too try trying two under until up upon us use used using very via want ' +
  'wanna was way we well went were what whatever when where whether which while who whole whom whose why will with ' +
  'within without would yeah yes yet you your yours yourself im ive id ill dont didnt doesnt isnt arent wasnt wont ' +
  'cant couldnt shouldnt wouldnt youre youve theyre whats heres theres lemme gotta also etc eg ie vs yep nope nah ' +
  'three four five six seven eight nine ten first second third another already able again actually basically ' +
  'currently instead exactly properly simply literally probably definitely totally better best bit big small ' +
  'same different similar each both new old full half whole fine great nice cool ' +
  // hinglish fillers
  'hai hain ho hoga hogi kya kyu kyun kyon ki ka ke ko se me mein main mai mera meri mere tera teri tere tum tu aap ' +
  'ye yeh wo woh voh is us isko usko isme usme inko unko kar karo karna karke kiya kiye kr kro krna nahi nhi na ' +
  'haan han ha bhi bas abhi aur ek do jo jab tab toh to fir phir thoda sab sabhi kuch koi agar lekin par pe ' +
  'wala wali wale raha rahi rahe tha thi the hua hui hue gaya gayi gaye de dena diya dedo lo lena liya chahiye ' +
  'matlab accha acha achha theek thik sahi bilkul waise aise jaise kaise kitna kidhar idhar udhar yaha waha ' +
  'esa aisa vaisa wesa kese kaisa karde karke karne karna kardo krde krdo hoja hojaye chal chalo dekh dekho bata batao ' +
  'sirf wahi yahi usse isse unka inka apna apne apni mujhe tujhe humko tumko hum ham ' +
  'check write shall ones simple white black test state copy push gap bar ok okay done fine help tell ask ' +
  // generic dev / design / ui words
  'add added adding remove removed change changed changes update updated fix fixed fixing create created build ' +
  'file files folder code text texts color colors colour page pages image images img button buttons screen screens ' +
  'top bottom left right center centre size sizes width height full small large section sections card cards icon ' +
  'icons font fonts style styles design designs data user users item items list value values line lines layout ' +
  'component components version versions element elements content background border padding margin var div span ' +
  'class const function return true false null undefined import export default px rem em rgb rgba hex auto none ' +
  'display flex grid absolute relative position opacity transform transition animation hover click link links ' +
  'app apps web site website project projects work working works run running time times day days thing example ' +
  'http https www com html css js jsx ts tsx json md png jpg jpeg svg gif mp4 pdf src dist npm node api url'
).split(/\s+/));

// Strip things that look like code, paths, links and markup before counting words.
function cleanForWords(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/<[^>]{1,200}>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[A-Za-z]:\\\S*/g, ' ')
    .replace(/(^|\s)[.~]?\/[\w.\/-]+/g, ' ')
    .replace(/#[0-9a-f]{3,8}\b/gi, ' ')
    .split('\n')
    // drop lines that read like code or css
    .filter((l) => (l.match(/[;{}=<>()[\]]/g) || []).length < 3 && !/^\s*[\w-]+\s*:\s*[^ ]+;?\s*$/.test(l))
    .join('\n');
}
function tokenize(text) {
  const out = [];
  for (const raw of cleanForWords(text).split(/\s+/)) {
    if (!raw) continue;
    if (/[_\d]|[a-z][A-Z]|\.\w{1,5}$|::|=>/.test(raw)) continue; // snake_case, camelCase, file.ext, numbers
    const w = raw.toLowerCase().replace(/^[^\p{L}]+|[^\p{L}']+$/gu, '').replace(/'s$/, '').replace(/'/g, '');
    if (w.length >= 3 && w.length <= 20 && /^\p{L}+$/u.test(w)) out.push(w);
  }
  return out;
}

// One slip away: adjacent swap, one wrong letter (not the first), or one missing/extra
// letter that isn't at the very end (so file/files and add/added don't count).
function typoOf(w, c) {
  if (w === c) return false;
  const lw = w.length, lc = c.length;
  if (lw === lc) {
    const diff = [];
    for (let i = 0; i < lw; i++) if (w[i] !== c[i]) { diff.push(i); if (diff.length > 2) return false; }
    if (diff.length === 1) return diff[0] > 0;
    return diff.length === 2 && diff[1] === diff[0] + 1 && w[diff[0]] === c[diff[1]] && w[diff[1]] === c[diff[0]];
  }
  if (Math.abs(lw - lc) !== 1) return false;
  const [s, l] = lw < lc ? [w, c] : [c, w];
  let i = 0;
  while (i < s.length && s[i] === l[i]) i++;
  if (i === 0 || i >= s.length - 1) return false;
  return s.slice(i) === l.slice(i + 1);
}

// ---------- swears, in many languages (only used to keep them out of top words; never output) ----------
// Whole-word matches only. Ambiguous words that are ordinary in another language
// (mist, sala, kut, porca, lode) are left out on purpose.
const SWEARS = {
  english: ['\\p{L}*fuck\\p{L}*', '\\p{L}+shit\\p{L}*','f+u+c+k+\\p{L}*', 'fck\\p{L}*', 'fuk\\p{L}*', 'fkn', 'fking', 'motherf\\p{L}*', 'mf', 'shit\\p{L}*', 'bullshit',
    'sh\\*t', 'f\\*+k', 'f\\*+ck', 'damn\\p{L}*', 'goddamn', 'crap\\p{L}*', 'bitch\\p{L}*', 'bastard\\p{L}*', 'asshole\\p{L}*', 'arsehole',
    'dick\\p{L}*', 'dumbass', 'jackass', 'piss\\p{L}*', 'wtf', 'stfu', 'ffs', 'bloody', 'twat', 'wank\\p{L}*', 'cunt\\p{L}*', 'prick', 'screw you'],
  hindi: ['bc', 'mc', 'bkl', 'bsdk', 'bhosd\\p{L}*', 'bhosad\\p{L}*', 'bhosri\\p{L}*', 'chut\\p{L}*', 'chu+tiy\\p{L}*', 'chutia\\p{L}*',
    'madarch\\p{L}*', 'maadarch\\p{L}*', 'madarhc\\p{L}*', 'behench\\p{L}*', 'bhench\\p{L}*', 'behnch\\p{L}*', 'benchod', 'gaand\\p{L}*', 'gandu', 'gand',
    'lund', 'lauda', 'lawda', 'lavde', 'lode', 'loda', 'randi\\p{L}*', 'haramkhor', 'harami\\p{L}*', 'kutt[aei]', 'kutiya', 'kamin[ae]', 'saal[aei]',
    'jhaat\\p{L}*', 'jhant\\p{L}*', 'tatt[ei]', 'chod\\p{L}*', 'chodu', 'gadha', 'ullu',
    'चूतिय\\p{L}*', 'चुतिय\\p{L}*', 'भोसड\\p{L}*', 'मादरचोद', 'बहनचोद', 'भेनचोद', 'गांड\\p{L}*', 'लौड़\\p{L}*', 'लंड', 'रंडी', 'हरामी', 'कुत्त\\p{L}*', 'साल[ाे]', 'चोद\\p{L}*'],
  spanish: ['puta\\p{L}*', 'puto', 'mierda', 'joder', 'jodid[oa]', 'coño', 'pendej\\p{L}*', 'cabr[oó]n\\p{L}*', 'carajo', 'verga', 'chinga\\p{L}*', 'culero', 'gilipollas', 'hostia'],
  portuguese: ['porra', 'caralho', 'merda', 'foda\\p{L}*', 'fodase', 'buceta', 'cacete', 'vsf', 'pqp', 'arrombad\\p{L}*'],
  french: ['merde', 'putain', 'connard\\p{L}*', 'salope', 'bordel', 'encul\\p{L}*', 'nique', 'ta gueule'],
  german: ['schei(?:ß|ss)e\\p{L}*', 'verdammt', 'arschloch', 'fick\\p{L}*', 'wichser', 'scheisse'],
  italian: ['cazzo', 'vaffanculo', 'stronz\\p{L}*', 'minchia', 'coglion\\p{L}*'],
  russian: ['blya\\p{L}*', 'blyat\\p{L}*', 'suka', 'pizd\\p{L}*', 'nahui', 'nahuy', 'ebat\\p{L}*', 'бля\\p{L}*', 'сука', 'пизд\\p{L}*', 'хуй\\p{L}*', 'хуе\\p{L}*', 'ебат\\p{L}*', 'нахуй', 'нахер'],
  turkish: ['amk', 'siktir\\p{L}*', 'orospu\\p{L}*'],
  polish: ['kurwa\\p{L}*', 'chuj\\p{L}*', 'pierdol\\p{L}*', 'jebać', 'jebac'],
  arabic: ['sharmoot\\p{L}*', 'kos omak', 'kosomak', 'ya ibn el\\p{L}*', 'شرموط\\p{L}*', 'كس امك'],
  'east asian': ['くそ', 'クソ', 'ちくしょう', '他妈的', '傻逼', '妈的','씨발', '시발', '개새끼', '병신'],
};
const CJK = /[぀-ヿ一-鿿가-힯]/;
const SWEAR_RES = Object.entries(SWEARS).map(([lang, list]) => {
  const words = list.filter((w) => !CJK.test(w));
  const cjk = list.filter((w) => CJK.test(w));
  return {
    lang,
    re: words.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${words.join('|')})(?![\\p{L}\\p{N}])`, 'giu') : null,
    cjk: cjk.length ? new RegExp(cjk.join('|'), 'gu') : null,
  };
});

// Languages you talk to Claude in, from script and a few Hinglish markers.
const HINGLISH = new Set('hai hain nahi nhi kya kyu kyun karo kar krna kro bhai yaar acha accha achha haan matlab abhi thoda mujhe tumhe kaise kaisa chahiye wala wali raha rahi bata batao dekh dekho sahi theek bilkul samjha samajh'.split(' '));
function scriptOf(text) {
  if (/[ऀ-ॿ]/.test(text)) return 'hindi';
  if (/[Ѐ-ӿ]/.test(text)) return 'russian';
  if (/[؀-ۿ]/.test(text)) return 'arabic';
  if (/[぀-ヿ]/.test(text)) return 'japanese';
  if (/[가-힯]/.test(text)) return 'korean';
  if (/[一-鿿]/.test(text)) return 'chinese';
  const ws = text.toLowerCase().match(/[a-z]+/g) || [];
  if (ws.filter((w) => HINGLISH.has(w)).length >= 2) return 'hinglish';
  return 'english';
}

// ---------- main ----------
async function main() {
  const projectsDir = path.join(CLAUDE_DIR, 'projects');
  const files = fs.existsSync(projectsDir) ? walk(projectsDir) : [];
  const historyPath = path.join(CLAUDE_DIR, 'history.jsonl');
  if (!files.length && !fs.existsSync(historyPath)) {
    console.error(`No Claude Code data found in ${CLAUDE_DIR}. Claude Wrapped only works with Claude Code.`);
    process.exit(2);
  }

  const seenUuid = new Set();
  const seenToolUse = new Set();
  const usageById = new Map();       // message id -> token usage
  const costBySession = {};
  const eventTimes = [];             // human + assistant timestamps, for active time
  const sessions = {};               // sessionId -> {first, last, prompts, project, surface, times[]}
  const prompts = [];                // {ts, text, project, sessionId}
  const lastAssistantTs = {};        // sessionId -> ts of Claude's latest reply, for your reply speed
  const replyGaps = [];
  const tools = {}, mcpServers = {}, mcpServerTools = {}, skillsUsed = {}, slashCommands = {};
  const editedFiles = {}, editedExt = {}, shellPrograms = {}, webDomains = {};
  const permissionModes = {}, efforts = {}, models = {};
  const prRepos = {}, prUrls = new Set();
  const rateLimitTimes = [];
  const projectDetail = {}, monthProjects = {};
  const n = { interrupts: 0, images: 0, subagentRuns: 0, compactions: 0, apiErrors: 0, toolDenials: 0, fastReplies: 0,
    thinkingMs: 0, claudeWorkMs: 0, gitCommits: 0, gitPushes: 0, deploys: 0, installs: 0, planModeExits: 0, ultrathink: 0 };
  let biggestContext = 0;
  let firstModel = null, lastModel = null;

  // ----- 1. session logs -----
  for (const file of files) {
    if (/[\\/]subagents[\\/]/.test(file)) {
      try { if (fs.statSync(file).mtimeMs >= WINDOW_START) n.subagentRuns++; } catch {}
    }
    const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8' }), crlfDelay: Infinity });
    for await (const line of rl) {
      // Cheap filters first: most bytes are tool output and request dumps we don't need.
      if (line.length < 20) continue;
      const isUser = line.includes('"type":"user"');
      const isAssistant = line.includes('"type":"assistant"');
      const isSystem = line.includes('"type":"system"');
      const isOther = line.includes('"type":"cost-state"') || line.includes('"type":"pr-link"');
      if (!isUser && !isAssistant && !isSystem && !isOther) continue;
      if (line.includes('"type":"api-request')) continue;
      if (isUser && !isAssistant && line.includes('"tool_use_id"') && !line.includes('Request interrupted') && !line.includes('toolDenialKind')) continue;
      if (isSystem && !isUser && !isAssistant && !/"subtype":"(turn_duration|compact_boundary|api_error)"/.test(line)) continue;

      let d;
      try { d = JSON.parse(line); } catch { continue; }

      if (d.type === 'cost-state') {
        const s = costBySession[d.sessionId] || (costBySession[d.sessionId] = { cost: 0, added: 0, removed: 0, start: d.startTime || 0 });
        s.cost = Math.max(s.cost, d.totalCostUSD || 0);
        s.added = Math.max(s.added, d.totalLinesAdded || 0);
        s.removed = Math.max(s.removed, d.totalLinesRemoved || 0);
        continue;
      }
      if (d.type === 'pr-link') {
        const ts = Date.parse(d.timestamp);
        if (inWindow(ts) && d.prUrl && !prUrls.has(d.prUrl)) { prUrls.add(d.prUrl); inc(prRepos, d.prRepository || 'repo'); }
        continue;
      }

      const ts = Date.parse(d.timestamp);
      if (!ts || !inWindow(ts)) continue;
      if (d.uuid) { if (seenUuid.has(d.uuid)) continue; seenUuid.add(d.uuid); }

      if (d.type === 'system') {
        if (d.subtype === 'turn_duration') n.claudeWorkMs += d.durationMs || 0;
        else if (d.subtype === 'compact_boundary') {
          n.compactions++;
          const pre = d.compactMetadata && d.compactMetadata.preTokens;
          if (pre > biggestContext) biggestContext = pre;
        } else if (d.subtype === 'api_error') n.apiErrors++;
        continue;
      }

      if (d.type === 'assistant') {
        const m = d.message || {};
        if (d.error === 'rate_limit') { rateLimitTimes.push(ts); continue; }
        if (m.model === '<synthetic>' || d.isApiErrorMessage) continue;
        eventTimes.push(ts);
        if (!d.isSidechain && d.sessionId) {
          lastAssistantTs[d.sessionId] = ts;
          const s = sessions[d.sessionId];
          if (s) { s.times.push(ts); s.last = Math.max(s.last, ts); }
        }
        if (m.id && m.usage) {
          const u = m.usage;
          const rec = { model: m.model || 'unknown', input: u.input_tokens || 0, output: u.output_tokens || 0,
            cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, ts, fast: u.speed === 'fast' };
          const prev = usageById.get(m.id);
          if (!prev) {
            usageById.set(m.id, rec);
            if (d.thinkingDurationMs) n.thinkingMs += d.thinkingDurationMs;
            if (d.effort) inc(efforts, d.effort);
            if (!firstModel || ts < firstModel.ts) firstModel = { model: rec.model, ts };
            if (!lastModel || ts > lastModel.ts) lastModel = { model: rec.model, ts };
            const ctx = rec.input + rec.cacheRead + rec.cacheWrite;
            if (ctx > biggestContext) biggestContext = ctx;
          } else if (rec.output > prev.output) usageById.set(m.id, rec);
        }
        if (Array.isArray(m.content)) {
          for (const b of m.content) {
            if (!b || b.type !== 'tool_use' || seenToolUse.has(b.id)) continue;
            seenToolUse.add(b.id);
            const name = b.name || 'unknown';
            if (isHousekeeping(name)) continue;
            inc(tools, name);
            const inp = b.input || {};
            if (name.startsWith('mcp__')) {
              const [, server = 'unknown', tool = ''] = name.split('__');
              inc(mcpServers, server);
              const st = mcpServerTools[server] || (mcpServerTools[server] = {});
              inc(st, tool);
            }
            if (name === 'Skill' && inp.skill) inc(skillsUsed, inp.skill);
            if (name === 'ExitPlanMode') n.planModeExits++;
            if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(name)) {
              const fp = String(inp.file_path || inp.notebook_path || '');
              if (fp) {
                const base = fp.split(/[\\/]/).pop();
                inc(editedFiles, base);
                const ext = base.includes('.') ? base.split('.').pop().toLowerCase() : '(none)';
                inc(editedExt, ext);
              }
            }
            if ((name === 'Bash' || name === 'PowerShell') && typeof inp.command === 'string') {
              const cmd = inp.command;
              if (/\bgit\s+commit\b/.test(cmd)) n.gitCommits++;
              if (/\bgit\s+push\b/.test(cmd)) n.gitPushes++;
              if (/\b(vercel|netlify|wrangler|firebase)\b.*\bdeploy\b|\bgh\s+pr\s+create\b/.test(cmd)) n.deploys++;
              if (/\b(npm|pnpm|yarn|bun)\s+(i|install|add)\b|\bpip3?\s+install\b/.test(cmd)) n.installs++;
              // first real program in the command: skip cd, env vars and wrappers
              for (const seg of cmd.split(/&&|\|\||;|\|/)) {
                const words = seg.trim().split(/\s+/).filter((w) => w && !/^\w+=/.test(w));
                let prog = words[0];
                if (!prog || ['cd', 'echo', 'sleep', 'set', 'export', 'Start-Sleep', 'Set-Location'].includes(prog)) continue;
                if (['sudo', 'npx', 'time', 'timeout', '&'].includes(prog)) prog = words[1] || prog;
                prog = String(prog).replace(/^["'&]+|["']+$/g, '').split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase();
                if (prog && /^[\w.-]{1,30}$/.test(prog) && !/^\d/.test(prog)) inc(shellPrograms, prog);
                break;
              }
            }
            if (name === 'WebFetch' && inp.url) {
              try { inc(webDomains, new URL(inp.url).hostname.replace(/^www\./, '')); } catch {}
            }
          }
        }
        continue;
      }

      // user line
      if (d.toolDenialKind) n.toolDenials++;
      const c = d.message && d.message.content;
      const raw = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && b.text) || '').join('\n') : '';
      if (raw.includes('[Request interrupted by user')) { n.interrupts++; continue; }
      const cmd = raw.match(/<command-name>\/?([^<\s]+)<\/command-name>/);
      if (cmd && !d.isSidechain) inc(slashCommands, '/' + cmd[1]);
      const text = humanText(d);
      if (!text) continue;
      if (Array.isArray(c)) n.images += c.filter((b) => b && b.type === 'image').length;
      const sid = d.sessionId || file;
      if (lastAssistantTs[sid]) {
        const gap = ts - lastAssistantTs[sid];
        if (gap > 0 && gap < 30 * 60 * 1000) { replyGaps.push(gap); if (gap < 10000) n.fastReplies++; }
      }
      if (d.permissionMode) inc(permissionModes, d.permissionMode);
      addPrompt({ ts, text, sid, project: projectName(d.cwd), surface: d.entrypoint || 'cli' });
      const slash = text.match(/^\/([\w:-]+)/);
      if (slash && !cmd) inc(slashCommands, '/' + slash[1]);
    }
  }

  function addPrompt({ ts, text, sid, project, surface }) {
    eventTimes.push(ts);
    const s = sessions[sid] || (sessions[sid] = { first: ts, last: ts, prompts: 0, project, surface, times: [] });
    s.first = Math.min(s.first, ts);
    s.last = Math.max(s.last, ts);
    s.prompts++;
    s.times.push(ts);
    prompts.push({ ts, text, project, sessionId: sid });
    // per-project "artist card" and per-month "time machine"
    const pd = projectDetail[project] || (projectDetail[project] = { first: ts, last: ts, days: new Set(), months: {} });
    pd.first = Math.min(pd.first, ts); pd.last = Math.max(pd.last, ts);
    pd.days.add(localDate(ts)); inc(pd.months, localMonth(ts));
    inc(monthProjects[localMonth(ts)] || (monthProjects[localMonth(ts)] = {}), project);
  }

  // ----- 2. prompt history: sessions whose logs were already cleaned up -----
  let historyPrompts = 0;
  if (fs.existsSync(historyPath)) {
    for (const line of fs.readFileSync(historyPath, 'utf8').split('\n')) {
      if (!line) continue;
      let h; try { h = JSON.parse(line); } catch { continue; }
      const ts = h.timestamp;
      if (!inWindow(ts) || !h.display || (h.sessionId && sessions[h.sessionId] && !sessions[h.sessionId].fromHistory)) continue;
      const sid = h.sessionId || 'history-' + localDate(ts);
      const text = String(h.display).trim();
      if (!text) continue;
      const isNew = !sessions[sid];
      addPrompt({ ts, text, sid, project: projectName(h.project), surface: 'cli' });
      if (isNew) sessions[sid].fromHistory = true;
      const slash = text.match(/^\/([\w:-]+)/);
      if (slash) inc(slashCommands, '/' + slash[1]);
      historyPrompts++;
    }
  }

  if (!prompts.length) {
    console.error(`No prompts found between ${localDate(WINDOW_START)} and ${localDate(WINDOW_END)}.`);
    process.exit(2);
  }

  // ----- 3. daily activity cache: days older than any surviving log -----
  const cache = readJSON(path.join(CLAUDE_DIR, 'stats-cache.json'));
  const cacheDays = new Set();
  if (cache && Array.isArray(cache.dailyActivity)) {
    for (const day of cache.dailyActivity) {
      const ts = Date.parse(day.date + 'T12:00:00');
      if (inWindow(ts) && (day.messageCount || 0) > 0) cacheDays.add(day.date);
    }
  }

  // ----- 4. lifetime counters and setup -----
  const cfg = readJSON(path.join(HOME, '.claude.json')) || readJSON(path.join(CLAUDE_DIR, '.claude.json')) || {};
  let installedSkills = 0;
  try { installedSkills = fs.readdirSync(path.join(CLAUDE_DIR, 'skills'), { withFileTypes: true }).filter((e) => e.isDirectory()).length; } catch {}
  const plugins = readJSON(path.join(CLAUDE_DIR, 'plugins', 'installed_plugins.json'));
  const installedPlugins = plugins && plugins.plugins ? Object.keys(plugins.plugins).length : 0;
  const lifetimeSkills = {};
  for (const [k, v] of Object.entries(cfg.skillUsage || {})) if (v && v.usageCount) lifetimeSkills[k] = v.usageCount;
  for (const [k, v] of Object.entries(skillsUsed)) lifetimeSkills[k] = Math.max(lifetimeSkills[k] || 0, v);

  // ---------- time ----------
  prompts.sort((a, b) => a.ts - b.ts);
  eventTimes.sort((a, b) => a - b);
  let activeMs = 0;
  for (let i = 1; i < eventTimes.length; i++) {
    const gap = eventTimes[i] - eventTimes[i - 1];
    if (gap <= ACTIVE_GAP_MS) activeMs += gap;
  }
  const hours = Array(24).fill(0);
  const weekdays = Array(7).fill(0); // 0 = Sunday
  const byDay = {}, byMonth = {};
  let lateNight = 0, earlyBird = 0, weekend = 0;
  for (const p of prompts) {
    const d = new Date(p.ts);
    hours[d.getHours()]++;
    weekdays[d.getDay()]++;
    inc(byDay, localDate(p.ts));
    const mk = localMonth(p.ts);
    const m = byMonth[mk] || (byMonth[mk] = { prompts: 0, outputTokens: 0, totalTokens: 0 });
    m.prompts++;
    if (d.getHours() < 5) lateNight++;
    if (d.getHours() >= 5 && d.getHours() < 9) earlyBird++;
    if (d.getDay() === 0 || d.getDay() === 6) weekend++;
  }
  const activeDays = new Set([...Object.keys(byDay), ...cacheDays]);
  const days = [...activeDays].sort();
  let longestStreak = 0, run = 0, prevDay = null, streakEnd = null;
  for (const day of days) {
    const t = Date.parse(day + 'T12:00:00');
    run = prevDay && Math.round((t - prevDay) / 864e5) === 1 ? run + 1 : 1;
    if (run > longestStreak) { longestStreak = run; streakEnd = day; }
    prevDay = t;
  }
  // longest break between active days
  let longestBreak = 0, breakEnd = null;
  for (let i = 1; i < days.length; i++) {
    const gap = Math.round((Date.parse(days[i] + 'T12:00:00') - Date.parse(days[i - 1] + 'T12:00:00')) / 864e5) - 1;
    if (gap > longestBreak) { longestBreak = gap; breakEnd = days[i]; }
  }
  const busiestDays = top(byDay, 3, 'date', 'prompts');
  const peakHour = hours.indexOf(Math.max(...hours));
  // When your day with Claude starts. Days roll over at 5am, so a 2am session counts as the night before.
  const DAY_SHIFT = 5 * 36e5;
  const firstPromptByDay = {};
  for (const p of prompts) { const k = localDate(p.ts - DAY_SHIFT); if (!(k in firstPromptByDay)) firstPromptByDay[k] = p.ts; }
  const startMinutes = Object.values(firstPromptByDay).map((ts) => { const d = new Date(ts - DAY_SHIFT); return (d.getHours() * 60 + d.getMinutes() + 300) % 1440; });

  // ---------- tokens ----------
  const tok = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, fastMessages: 0 };
  for (const u of usageById.values()) {
    tok.input += u.input; tok.output += u.output; tok.cacheRead += u.cacheRead; tok.cacheWrite += u.cacheWrite;
    if (u.fast) tok.fastMessages++;
    const total = u.input + u.output + u.cacheRead + u.cacheWrite;
    const bm = models[u.model] || (models[u.model] = { messages: 0, outputTokens: 0, totalTokens: 0 });
    bm.messages++; bm.outputTokens += u.output; bm.totalTokens += total;
    const mk = localMonth(u.ts);
    const m = byMonth[mk] || (byMonth[mk] = { prompts: 0, outputTokens: 0, totalTokens: 0 });
    m.outputTokens += u.output; m.totalTokens += total;
  }
  tok.total = tok.input + tok.output + tok.cacheRead + tok.cacheWrite;
  const costs = Object.values(costBySession).filter((s) => !s.start || s.start >= WINDOW_START);
  const costUSD = costs.reduce((a, s) => a + s.cost, 0);

  rateLimitTimes.sort((a, b) => a - b);
  let limitHits = 0, lastHit = -Infinity;
  for (const t of rateLimitTimes) { if (t - lastHit > 30 * 60 * 1000) limitHits++; lastHit = t; }

  // ---------- sessions ----------
  const sessList = Object.values(sessions);
  const surfaces = {};
  for (const s of sessList) {
    const key = /desktop/.test(s.surface) ? 'desktop' : /vscode|cursor|jetbrains|ide/.test(s.surface) ? 'ide'
      : /web|remote/.test(s.surface) ? 'web' : /sdk/.test(s.surface) ? 'sdk' : 'cli';
    inc(surfaces, key);
  }
  const projects = {};
  for (const s of sessList) {
    const p = projects[s.project] || (projects[s.project] = { prompts: 0, sessions: 0 });
    p.prompts += s.prompts; p.sessions++;
  }
  const topProjects = Object.entries(projects).sort((a, b) => b[1].prompts - a[1].prompts).slice(0, 5).map(([name, v]) => {
    const pd = projectDetail[name];
    const peak = top(pd.months, 1, 'month', 'prompts')[0];
    return { name, ...v, firstDay: localDate(pd.first), lastDay: localDate(pd.last), daysWorked: pd.days.size,
      peakMonth: peak && peak.month, shareOfPrompts: +(v.prompts / prompts.length).toFixed(3) };
  });
  // "time machine": your main project each month
  const monthTopProject = Object.keys(monthProjects).sort().map((m) => ({ month: m, ...top(monthProjects[m], 1, 'project', 'prompts')[0] }));

  // "top genres": what kind of work you used Claude for, scored from edits, tools and skills
  const genreScore = {};
  const extGenre = { html: 'frontend', css: 'frontend', scss: 'frontend', tsx: 'frontend', jsx: 'frontend', vue: 'frontend', svelte: 'frontend', astro: 'frontend',
    js: 'javascript', ts: 'javascript', mjs: 'javascript', cjs: 'javascript', py: 'python', ipynb: 'python', go: 'backend', rs: 'backend', java: 'backend',
    rb: 'backend', php: 'backend', sql: 'data', csv: 'data', xlsx: 'data', md: 'writing', mdx: 'writing', txt: 'writing', docx: 'writing',
    swift: 'mobile', kt: 'mobile', dart: 'mobile', json: 'config', yml: 'config', yaml: 'config', toml: 'config', svg: 'design', riv: 'motion', lottie: 'motion' };
  for (const [ext, c] of Object.entries(editedExt)) inc(genreScore, extGenre[ext] || 'other code', c);
  for (const [tool, c] of Object.entries(tools)) {
    const t = tool.toLowerCase();
    if (/figma|framer|mobbin|penpot|sketch|canva/.test(t)) inc(genreScore, 'design', c);
    else if (/rive|jitter|lottie|remotion|after.?effects|video|animation/.test(t)) inc(genreScore, 'motion', c);
    else if (/chrome|browser|playwright|puppeteer|computer/.test(t)) inc(genreScore, 'browser automation', c);
    else if (/github|gitlab|vercel|netlify|supabase|aws|docker/.test(t)) inc(genreScore, 'devops', c);
    else if (/notion|docs|slack|gmail|calendar|drive|linear|jira|asana/.test(t)) inc(genreScore, 'workspace', c);
    else if (/websearch|webfetch/.test(t)) inc(genreScore, 'research', c);
  }
  for (const [prog, c] of Object.entries(shellPrograms)) {
    if (/ffmpeg|ffprobe|remotion/.test(prog)) inc(genreScore, 'motion', c);
    else if (/docker|kubectl|terraform|vercel|gh/.test(prog)) inc(genreScore, 'devops', c);
    else if (/python|pip|uv/.test(prog)) inc(genreScore, 'python', c);
  }
  for (const [skill, c] of Object.entries(skillsUsed)) {
    if (/figma|design|ui|ux/.test(skill)) inc(genreScore, 'design', c * 10);
    else if (/motion|anim|video|remotion|lottie|rive/.test(skill)) inc(genreScore, 'motion', c * 10);
  }
  delete genreScore.config; delete genreScore['other code'];
  const genreTotal = sumVals(genreScore) || 1;
  const genres = top(genreScore, 5, 'genre', 'score').map((g) => ({ genre: g.genre, share: +(g.score / genreTotal).toFixed(2) }));

  // Three kinds of "longest": the longest sitting without a 15-minute break, the session
  // with the most prompts, and the session you kept coming back to over the most days.
  let marathon = { ms: 0, project: null, date: null, prompts: 0 };
  for (const s of sessList) {
    const t = [...s.times].sort((a, b) => a - b);
    let start = 0;
    for (let i = 1; i <= t.length; i++) {
      if (i === t.length || t[i] - t[i - 1] > ACTIVE_GAP_MS) {
        const ms = t[i - 1] - t[start];
        if (ms > marathon.ms) marathon = { ms, project: s.project, date: localDate(t[start]) };
        start = i;
      }
    }
  }
  const chattiest = sessList.reduce((a, s) => (s.prompts > a.prompts ? s : a), sessList[0]);
  const longestLived = sessList.reduce((a, s) => (s.last - s.first > a.last - a.first ? s : a), sessList[0]);
  const oneAndDone = sessList.filter((s) => s.prompts === 1).length;

  // ---------- tools ----------
  const sum = (names) => names.reduce((a, nm) => a + (tools[nm] || 0), 0);
  const mcpCalls = Object.entries(tools).filter(([nm]) => nm.startsWith('mcp__')).reduce((a, [, v]) => a + v, 0);
  // Connectors added on claude.ai show up under a random id; name them by their busiest tool
  // so Claude can tell what they are (use_figma -> Figma) when it writes the copy.
  const mcpList = Object.entries(mcpServers).sort((a, b) => b[1] - a[1]).map(([server, calls]) => ({
    name: isUuidish(server) ? null : server,
    connector: isUuidish(server),
    calls,
    topTools: top(mcpServerTools[server], 3).map((t) => t.name),
  }));

  // ---------- words, vibes, swears ----------
  const typed = prompts.filter((p) => p.text.length <= PASTE_CHARS && !p.text.startsWith('/'));
  const count = (re) => typed.reduce((a, p) => a + ((p.text.match(re) || []).length), 0);
  const startsWith = (re) => typed.filter((p) => re.test(p.text.trim())).length;

  const words = {}, wordSessions = {};
  for (const p of typed) {
    for (const w of tokenize(p.text)) {
      inc(words, w);
      (wordSessions[w] || (wordSessions[w] = new Set())).add(p.sessionId);
    }
  }

  const swearByLang = {}, swearWords = {}, swearDays = {};
  let swearPrompts = 0;
  for (const p of typed) {
    let hit = 0;
    for (const { lang, re, cjk } of SWEAR_RES) {
      for (const rx of [re, cjk]) {
        if (!rx) continue;
        for (const mm of p.text.matchAll(rx)) { hit++; inc(swearByLang, lang); inc(swearWords, mm[0].toLowerCase()); }
      }
    }
    if (hit) { swearPrompts++; inc(swearDays, localDate(p.ts), hit); }
  }
  const swearTotal = sumVals(swearByLang);

  const languages = {};
  for (const p of typed) inc(languages, scriptOf(p.text));

  const emojis = {};
  for (const p of typed) for (const e of p.text.match(/\p{Extended_Pictographic}/gu) || []) inc(emojis, e);

  const vibes = {
    thanks: count(/\b(thank(s| you)?|thx|ty|tysm|shukriya|dhanyavad)\b/gi),
    please: count(/\b(please|pls|plz|plis)\b/gi),
    sorry: count(/\b(sorry|my bad|maaf)\b/gi),
    bro: count(/\b(bro|bruh|dude|bhai|yaar|buddy)\b/gi),
    lol: count(/\b(lol|lmao|lmfao|haha+|hehe+|rofl)\b/gi),
    questions: typed.filter((p) => /\?\s*$/.test(p.text)).length,
    pushback: startsWith(/^(no\b|nope|nah|nahi|don'?t|stop|wait|wrong|that'?s (not|wrong)|not (what|like)|why (did|would) you)/i),
    iMeant: count(/\bi (meant|mean)\b/gi),
    stillBroken: count(/\b(still (not|doesn'?t|isn'?t|broken|same|wrong)|same (issue|error|problem))\b/gi),
    perfect: count(/\b(perfect|love it|awesome|amazing|great job|nice work|nailed it|beautiful)\b/gi),
    yesReplies: typed.filter((p) => /^(y|yes|yeah|yep|ok|okay|k|go|do it|continue|sure|proceed|next|done|haan)[.!]*$/i.test(p.text.trim())).length,
    allCaps: typed.filter((p) => p.text.length > 8 && p.text === p.text.toUpperCase() && /[A-Z]{4}/.test(p.text)).length,
    ultrathink: count(/\bultrathink\b/gi),
  };

  // typos: rare words one slip away from a word you use a lot
  const common = Object.entries(words).filter(([w, c]) => c >= 8 && !STOP.has(w));
  const byLen = {};
  for (const [w, c] of common) (byLen[w.length] || (byLen[w.length] = [])).push([w, c]);
  const typos = [];
  for (const [w, c] of Object.entries(words)) {
    if (c > 3 || w.length < 4 || STOP.has(w) || HINGLISH.has(w)) continue;
    let best = null;
    for (const L of [w.length - 1, w.length, w.length + 1]) {
      for (const [cand, cn] of byLen[L] || []) if (cn >= c * 8 && typoOf(w, cand) && (!best || cn > best[1])) best = [cand, cn];
    }
    if (best) typos.push({ typo: w, meant: best[0], times: c });
  }
  typos.sort((a, b) => b.times - a.times || b.typo.length - a.typo.length);

  // Top words: used across at least 3 sessions, so one long paste can't take over.
  const swearSet = new Set(Object.keys(swearWords));
  const topWords = Object.entries(words)
    .filter(([w]) => !STOP.has(w) && !swearSet.has(w) && wordSessions[w].size >= 3)
    .sort((a, b) => b[1] - a[1]).slice(0, 25).map(([word, cnt]) => ({ word, count: cnt, sessions: wordSessions[word].size }));

  const snippetPool = typed.filter((p) => p.text.length >= 12);
  const step = Math.max(1, Math.floor(snippetPool.length / 30));
  const snippets = [];
  for (let i = 0; i < snippetPool.length && snippets.length < 30; i += step) snippets.push(snippetPool[i].text.replace(/\s+/g, ' ').slice(0, 160));

  const lens = prompts.map((p) => p.text.length);
  const firstTs = prompts[0].ts, lastTs = prompts[prompts.length - 1].ts;
  const monthsSorted = Object.keys(byMonth).sort().map((m) => ({ month: m, ...byMonth[m] }));
  const busiestMonth = monthsSorted.reduce((a, m) => (m.prompts > a.prompts ? m : a), monthsSorted[0]);

  const stats = {
    v: 2,
    year: YEAR,
    generatedAt: new Date().toISOString(),
    range: {
      from: localDate(WINDOW_START),
      to: localDate(WINDOW_END),
      firstActivity: localDate(Math.min(firstTs, ...[...cacheDays].map((d) => Date.parse(d + 'T12:00:00')))),
      detailedFrom: localDate(firstTs), // prompts and words are only known from here on
      logRetentionDays: (readJSON(path.join(CLAUDE_DIR, 'settings.json')) || {}).cleanupPeriodDays || 30,
      sources: { sessionLogs: files.length, historyPrompts, cacheOnlyDays: [...cacheDays].filter((d) => !byDay[d]).length },
    },
    totals: {
      prompts: prompts.length,
      sessions: sessList.length,
      daysActive: activeDays.size,
      activeHours: Math.round(activeMs / 36e5),
      claudeThinkingHours: +(n.thinkingMs / 36e5).toFixed(1),
      toolCalls: sumVals(tools),
      projects: Object.keys(projects).length,
      imagesPasted: n.images,
      interrupts: n.interrupts,
      toolDenials: n.toolDenials,
      limitHits,
      apiErrors: n.apiErrors,
      compactions: n.compactions,
      biggestContextTokens: biggestContext,
    },
    time: {
      peakHour, hours, weekdays,
      lateNightPrompts: lateNight,
      earlyBirdPrompts: earlyBird,
      weekendShare: +(weekend / prompts.length).toFixed(2),
      medianDayStart: (() => { const m = median(startMinutes); return m == null ? null : `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; })(),
      longestStreakDays: longestStreak, longestStreakEnded: streakEnd,
      longestBreakDays: longestBreak, longestBreakEnded: breakEnd,
      busiestDays,
      busiestMonth: busiestMonth && { month: busiestMonth.month, prompts: busiestMonth.prompts },
      medianReplySeconds: replyGaps.length ? Math.round(median(replyGaps) / 1000) : null,
      repliesUnder10s: n.fastReplies,
    },
    sessions: {
      surfaces,
      marathon: { hours: +(marathon.ms / 36e5).toFixed(1), date: marathon.date },
      mostPrompts: { prompts: chattiest.prompts, date: localDate(chattiest.first) },
      longestLived: { days: Math.round((longestLived.last - longestLived.first) / 864e5), from: localDate(longestLived.first), to: localDate(longestLived.last) },
      oneAndDone,
      avgPrompts: +(prompts.length / sessList.length).toFixed(1),
    },
    tokens: { ...tok, costUSD: +costUSD.toFixed(2) },
    months: monthsSorted,
    models: {
      list: Object.entries(models).sort((a, b) => b[1].messages - a[1].messages).map(([model, v]) => ({ model, ...v })),
      first: firstModel && firstModel.model,
      latest: lastModel && lastModel.model,
      effort: efforts,
    },
    modes: permissionModes,
    tools: {
      groups: {
        shell: sum(['Bash', 'PowerShell']), fileReads: sum(['Read']), fileEdits: sum(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']),
        searches: sum(['Grep', 'Glob']), webFetches: sum(['WebFetch']), webSearches: sum(['WebSearch']),
        subagents: sum(['Agent', 'Task']), skills: sum(['Skill']), questionsAsked: sum(['AskUserQuestion']),
        mcp: mcpCalls, planMode: n.planModeExits,
        screenshots: Object.entries(tools).filter(([nm]) => /screenshot|__computer$|computer_batch/i.test(nm)).reduce((a, [, v]) => a + v, 0),
      },
      top: top(tools, 10),
      shellPrograms: top(shellPrograms, 8),
      subagentRuns: n.subagentRuns,
    },
    mcp: { servers: mcpList.slice(0, 8), serversUsed: mcpList.length, connectorsUsed: mcpList.filter((m) => m.connector).length },
    skills: { used: top(skillsUsed, 8), distinctUsed: Object.keys(skillsUsed).length, lifetimeTop: top(lifetimeSkills, 5) },
    slashCommands: top(slashCommands, 8),
    code: {
      linesAdded: costs.reduce((a, s) => a + s.added, 0),
      linesRemoved: costs.reduce((a, s) => a + s.removed, 0),
      filesEdited: Object.keys(editedFiles).length,
      languages: top(editedExt, 6, 'ext', 'edits'),
      gitCommits: n.gitCommits, gitPushes: n.gitPushes, prsOpened: prUrls.size, deploys: n.deploys, packageInstalls: n.installs,
      webDomains: top(webDomains, 5, 'domain', 'fetches'),
    },
    genres,
    vibes,
    languages,
    emojis: top(emojis, 5, 'emoji', 'count'),
    prompting: {
      medianChars: median(lens), avgChars: Math.round(lens.reduce((a, b) => a + b, 0) / lens.length),
      longestTypedChars: Math.max(0, ...typed.map((p) => p.text.length)), bigPastes: prompts.filter((p) => p.text.length > PASTE_CHARS).length,
    },
    setup: {
      usingSince: cfg.firstStartTime ? localDate(Date.parse(cfg.firstStartTime)) : null,
      appLaunches: cfg.numStartups || null,
      queuedPrompts: cfg.promptQueueUseCount || 0,
      installedSkills, installedPlugins,
      mcpServersConfigured: Object.keys(cfg.mcpServers || {}).length,
    },
  };
  // First name for "Buckle up, Yash": the Claude account's display name, else git's user name.
  let name = cfg.oauthAccount && (cfg.oauthAccount.displayName || cfg.oauthAccount.fullName);
  if (!name) { try { name = require('child_process').execSync('git config --global user.name', { encoding: 'utf8', timeout: 3000 }).trim(); } catch {} }
  name = name ? String(name).trim().split(/\s+/)[0] : null;

  const priv = {
    name,
    topProjects,
    monthTopProject,
    marathonProject: marathon.project,
    mostPromptsProject: chattiest.project,
    longestLivedProject: longestLived.project,
    mostEditedFiles: top(editedFiles, 5, 'file', 'edits'),
    prRepos: top(prRepos, 5, 'repo', 'prs'),
    topWords,
    typos: typos.slice(0, 15),
    firstPrompt: (() => {
      // first thing you actually typed this year, not a slash command
      const p = prompts.find((x) => !x.text.startsWith('/')) || prompts[0];
      const d = new Date(p.ts);
      return { date: localDate(p.ts), time: `${pad(d.getHours())}:${pad(d.getMinutes())}`, text: p.text.replace(/\s+/g, ' ').slice(0, 200) };
    })(),
    snippets,
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'stats.json'), JSON.stringify(stats, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'private.json'), JSON.stringify(priv, null, 2));
  console.log(`Claude Wrapped ${YEAR}: ${prompts.length} prompts in ${sessList.length} sessions, ${stats.range.from} to ${stats.range.to} (details from ${stats.range.detailedFrom}).`);
  console.log(`stats:   ${path.join(OUT_DIR, 'stats.json')}`);
  console.log(`private: ${path.join(OUT_DIR, 'private.json')}`);
}

main().catch((e) => { console.error('Claude Wrapped failed:', (e && e.stack) || e); process.exit(1); });
