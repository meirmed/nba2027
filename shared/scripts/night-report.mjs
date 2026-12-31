// READ-ONLY: every player's points for ONE night (default: the last night that has finished games). A night = noon to noon (Israel time): the evening games and the games
// after midnight are the same night; it is named after the evening it starts. Reads the saved points (pointsDetail) and CHANGES NOTHING; no page or change in the site is needed.
//
//   node scripts/night-report.mjs --key "C:\path\to\key.json"                   the last night
//   node scripts/night-report.mjs --key "C:\path\to\key.json" --date 2026-12-23   the night that started on the evening of 23.12
//   node scripts/night-report.mjs --backup "C:\path\to\backup.json" [--date ...]   from a backup file (no key needed)
//   node scripts/night-report.mjs --demo
// Options: --out <folder> (default exports), --logical (do not flip the Hebrew; only for a terminal that handles right-to-left text)  ->  also writes a CSV: one row per player, one column per game (Excel opens it).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { countsForStandings } from '../shared/games.js';
import { dayKeyOfMs } from '../shared/daykeys.js';
import { nightKeyOfMs } from '../shared/weeklySummary.js';
import { toCsv } from '../shared/exportPredictions.js';
import { computeAllPoints } from '../shared/standings.js';
import { buildSeason } from './lib/simulate.mjs';

const args = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (!argv[i].startsWith('--')) { console.error(`Unexpected argument: ${argv[i]}`); process.exit(1); }
  const k = argv[i].slice(2);
  if (k === 'demo' || k === 'help' || k === 'logical') args[k] = true; else { args[k] = argv[i + 1]; i += 1; }
}
if (args.help) { console.log('Usage: node scripts/night-report.mjs --key <key.json> | --backup <backup.json> | --demo  [--date YYYY-MM-DD] [--out folder]'); process.exit(0); }
// the Windows console draws every line left-to-right, so Hebrew comes out reversed: for the screen only, the Hebrew words are flipped (the CSV keeps the normal order)
const HEB = /[\u0590-\u05FF]/;
const visual = (t) => (args.logical || !HEB.test(t) ? t : t.split(' ').map((w) => (HEB.test(w) ? [...w].reverse().join('') : w)).reverse().join(' '));
const tsMs = (v) => (v?.toMillis ? v.toMillis() : typeof v === 'number' ? v : v?.__ts ?? null);

async function fromDatabase() {
  const adminRequire = createRequire(new URL('../functions/package.json', import.meta.url));
  const { initializeApp, cert } = adminRequire('firebase-admin/app');
  const { getFirestore } = adminRequire('firebase-admin/firestore');
  if (!fs.existsSync(args.key)) { console.error(`Key file not found: ${args.key}`); process.exit(1); }
  const key = JSON.parse(fs.readFileSync(args.key, 'utf8'));
  initializeApp({ credential: cert(key), projectId: key.project_id });
  const db = getFirestore();
  const [g, pts, det, set] = await Promise.all([db.collection('games').get(), db.collection('points').get(), db.collection('pointsDetail').get(), db.doc('appSettings/main').get()]);
  return {
    games: g.docs.map((d) => ({ id: d.id, ...d.data(), tipoffMs: tsMs(d.data().tipoff) })),
    points: Object.fromEntries(pts.docs.map((d) => [d.id, d.data()])),
    detail: Object.fromEntries(det.docs.map((d) => [d.id, d.data().byGame || {}])),
    settings: set.exists ? set.data() : {},
  };
}
function fromBackup() {
  const c = JSON.parse(fs.readFileSync(args.backup, 'utf8')).collections;
  return {
    games: Object.entries(c.games || {}).map(([id, x]) => ({ id, ...x, tipoffMs: tsMs(x.tipoff) })),
    points: c.points || {},
    detail: Object.fromEntries(Object.entries(c.pointsDetail || {}).map(([u, x]) => [u, x.byGame || {}])),
    settings: (c.appSettings || {}).main || {},
  };
}
function fromDemo() {
  const s = buildSeason({ users: 23, days: 40, gamesPerDay: 6, seed: 9 });
  const res = computeAllPoints({ games: s.games, predictions: s.predictions, uids: s.uids, scoring: undefined, countedRounds: ['RS'] });
  return { games: s.games, points: Object.fromEntries(s.uids.map((u, i) => [u, { name: `Player ${i + 1}` }])), detail: Object.fromEntries(s.uids.map((u) => [u, res[u].byGame])), settings: {} };
}
if (!args.demo && !args.key && !args.backup) { console.error('Give --key <key.json>, --backup <backup.json> or --demo (see --help).'); process.exit(1); }
const d = args.demo ? fromDemo() : args.backup ? fromBackup() : await fromDatabase();

const counted = d.settings.countedRounds || ['RS'];
const done = d.games.filter((g) => g.tipoffMs && countsForStandings(g, counted) && g.status === 'finished' && Number.isInteger(g.s1) && Number.isInteger(g.s2)).sort((a, b) => a.tipoffMs - b.tipoffMs);
const nights = [...new Set(done.map((g) => nightKeyOfMs(g.tipoffMs)))];
const night = args.date || nights[nights.length - 1];
const games = done.filter((g) => nightKeyOfMs(g.tipoffMs) === night);
if (games.length === 0) { console.error(`No finished counted games in the night of ${night}. Nights with games: ${nights.slice(-8).join(', ')}`); process.exit(1); }
const waiting = d.games.filter((g) => g.tipoffMs && countsForStandings(g, counted) && g.status !== 'finished' && g.status !== 'cancelled' && nightKeyOfMs(g.tipoffMs) === night);

const hm = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone: d.settings.timezone || 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' }).format(new Date(ms));
const uids = Object.keys(d.detail).filter((u) => d.points[u] && d.points[u].isAdmin !== true && d.points[u].paid !== false);
const rows = uids.map((uid) => {
  const per = games.map((g) => d.detail[uid]?.[g.id] || null);
  const played = per.filter(Boolean);
  return {
    uid, name: d.points[uid].name || uid, per,
    pts: played.reduce((s, x) => s + (x.pts || 0), 0), n: played.length, hits: played.filter((x) => x.w).length, exact: played.filter((x) => x.x).length,
    jokers: played.filter((x) => x.j).length, dice: played.filter((x) => x.a).length, jokerPts: played.filter((x) => x.j).reduce((s, x) => s + (x.pts || 0), 0),
  };
}).sort((a, b) => b.pts - a.pts || b.hits - a.hits || a.name.localeCompare(b.name, 'he'));
let rank = 0;
rows.forEach((r, i) => { if (i === 0 || r.pts !== rows[i - 1].pts) rank = i + 1; r.rank = rank; });

const L = [];
L.push(`${args.demo ? '[DEMO DATA] ' : ''}THE NIGHT OF ${night}: ${games.length} finished games (noon to noon, Israel time). READ-ONLY.`);
games.forEach((g) => L.push(`  ${hm(g.tipoffMs)}  ${String(g.t1).padEnd(4)} ${g.s1} - ${g.s2} ${g.t2}`));
if (waiting.length) L.push(`  NOTE: ${waiting.length} game(s) of this night are not finished yet and are NOT included: ${waiting.map((g) => `${g.t1}-${g.t2}`).join(', ')}`);
L.push('');
L.push(`${'#'.padStart(3)}  ${'Player'.padEnd(22)} ${'Points'.padStart(6)} ${'Games'.padStart(6)} ${'Winner'.padStart(7)} ${'Exact'.padStart(6)} ${'Joker'.padStart(6)} ${'Dice'.padStart(5)}`);
rows.forEach((r) => L.push(`${String(r.rank).padStart(3)}  ${visual(r.name).padEnd(22)} ${String(r.pts).padStart(6)} ${String(r.n).padStart(6)} ${String(r.hits).padStart(7)} ${String(r.exact).padStart(6)} ${r.jokers ? `+${r.jokerPts}`.padStart(6) : '     -'} ${String(r.dice).padStart(5)}`));
const total = rows.reduce((s, r) => s + r.pts, 0);
L.push('');
L.push(`Total points of the night: ${total}.  Average per player: ${(total / rows.length).toFixed(1)}.  Joker column = points of the game(s) with the joker (already doubled).  Dice = games filled by the dice.`);
console.log(L.join('\n'));

const out = args.out || 'exports';
fs.mkdirSync(out, { recursive: true });
const cell = (x) => (x ? `${x.pts}${x.j ? ' (joker)' : ''}${x.a ? ' (dice)' : ''}` : '-');
const csv = toCsv([['rank', 'player', 'points', 'games', 'winner hits', 'exact', 'jokers', 'dice', ...games.map((g) => `${g.t1}-${g.t2} ${g.s1}:${g.s2}`)], ...rows.map((r) => [r.rank, r.name, r.pts, r.n, r.hits, r.exact, r.jokers, r.dice, ...r.per.map(cell)])]);
const file = path.join(out, `night_${night}.csv`);
fs.writeFileSync(file, csv);
console.log(`CSV (one column per game): ${file}   [${dayKeyOfMs(Date.now())}]`);
