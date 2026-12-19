// "Weekly summary" (admin): the interesting things that happened in a week of the game, found in the data, and a short funny text about them
// (at most 520 words, 4-5 paragraphs, metaphors from different worlds). Pure functions: the screen only loads the data. The facts are computed from
// points/{uid}.byDay (rank changes, leaders), the published picks of the week's games (streaks, hard games, jokers, exact / unique hits) and the scoring.
import { addDaysToKey, dayKeyOfMs } from './daykeys.js';
import { scoreGamePicks } from './standings.js';
import { buildBracket } from './midTournament.js';
import { rankAt } from './rankMoves.js';
export { rankAt }; // (the tests import it from here)
import { buildCup, CUP_ADVANCE_1, CUP_ADVANCE_2, CUP_GROUPS_1, CUP_GROUPS_2 } from './h2hCup.js';

export const MAX_WORDS = 520;
export const MAX_FACTS = 16;
export const MAX_DICE_GAMES = 6; // a player with MORE games than this filled by the dice (auto-fill) in the period is not counted in the summary
const r2 = (x) => Math.round(x * 100) / 100;
const byName = (a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'he') || String(a.uid).localeCompare(String(b.uid));
export const wordCount = (text) => String(text || '').trim().split(/\s+/).filter(Boolean).length;

// a Hebrew prefix letter on a name: "לדן" with a Hebrew name, "ל-Nir" with a Latin one
const pre = (letter, name) => (/^[\u0590-\u05FF]/.test(String(name)) ? `${letter}${name}` : `${letter}-${name}`);

// the name of a competition inside a sentence ("ראש בראש" is itself an expression, so it is quoted: ב״ראש בראש״)
const cn = (c) => (c === 'ראש בראש' ? '״ראש בראש״' : c);

const dow = (key) => new Date(`${key}T12:00:00Z`).getUTCDay(); // 0 = Sunday (the Israeli week starts on Sunday)

/** The weeks to choose from: [this week so far, the last completed week, ...]. {lo, hi, current}. */
export function weekOptions(todayKey, completed = 5) {
  const sunday = addDaysToKey(todayKey, -dow(todayKey));
  const out = [{ lo: sunday, hi: todayKey, current: true }];
  for (let i = 1; i <= completed; i += 1) { const lo = addDaysToKey(sunday, -7 * i); out.push({ lo, hi: addDaysToKey(lo, 6), current: false }); }
  return out;
}

// ---- time: the summary period runs from Saturday 20:00 to Saturday 20:00 (Israel time); a "night" = the games from noon to noon (evening games belong to the same night) ----
const TZ = 'Asia/Jerusalem';
const HOUR = 3600000;
const WEEK_MS = 7 * 24 * HOUR;
const REF_WALL = (2 * 24 + 20) * HOUR; // Saturday 3 Jan 1970, 20:00 on the Israeli wall clock (read as UTC)
let wallFmt = null;
/** Israel wall clock minus UTC at an instant, in ms (DST included). */
function tzOffsetMs(ms) {
  wallFmt ||= new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const o = Object.fromEntries(wallFmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+o.year, +o.month - 1, +o.day, +o.hour, +o.minute, +o.second) - Math.floor(ms / 1000) * 1000;
}
/** The instant of a wall-clock time (given as a UTC-read number). */
const wallToMs = (wall) => { const a = wall - tzOffsetMs(wall); return wall - tzOffsetMs(a); };
const dayStartMs = (key) => wallToMs(Date.parse(`${key}T00:00:00Z`));
const weekIdxOf = (ms) => Math.floor((ms + tzOffsetMs(ms) - REF_WALL) / WEEK_MS);
const weekStartMs = (idx) => wallToMs(REF_WALL + idx * WEEK_MS);
/** The night of a game: the Israel date of (start - 12 hours). A game at 21:00 and one at 02:00 the next morning are the same night. */
export const nightKeyOfMs = (ms) => dayKeyOfMs(ms - 12 * HOUR);

/** The periods to choose from: [this period so far, the last completed one, ...]. {loMs, hiMs (exclusive), current}. A new period starts every Saturday at 20:00. */
export function windowOptions(nowMs, completed = 5) {
  const idx = weekIdxOf(nowMs);
  const out = [{ loMs: weekStartMs(idx), hiMs: nowMs + 1, current: true }];
  for (let i = 1; i <= completed; i += 1) out.push({ loMs: weekStartMs(idx - i), hiMs: weekStartMs(idx - i + 1), current: false });
  return out;
}

/** Game points per player per game with the time of the game: [{uid, ms, pts}]. detailByUid = {uid: byGame}, msByGameId = {gameId: tip-off ms}. */
export function ledgerFromDetail(detailByUid, msByGameId) {
  const out = [];
  Object.entries(detailByUid || {}).forEach(([uid, byGame]) => Object.entries(byGame || {}).forEach(([gid, v]) => { const ms = msByGameId[gid]; if (ms && Number.isFinite(v?.pts)) out.push({ uid, ms, pts: v.pts }); }));
  return out;
}
/** The season's real (not dice) picks per player, oldest first: {uid: [{ms, w}]}, w = the winner was right. For streaks that started before the period. */
export function streaksFromDetail(detailByUid, msByGameId) {
  const out = {};
  Object.entries(detailByUid || {}).forEach(([uid, byGame]) => {
    const list = [];
    Object.entries(byGame || {}).forEach(([gid, v]) => { const ms = msByGameId[gid]; if (ms && !v?.a) list.push({ ms, w: v?.w ? 1 : 0 }); });
    out[uid] = list.sort((a, b) => a.ms - b.ms);
  });
  return out;
}
/** The same from points/{uid}.byDay when there is no per-game data: a day's points count at 20:00 of that day. */
export function ledgerFromByDay(rows) {
  const out = [];
  rows.forEach((r) => Object.entries(r.byDay || {}).forEach(([day, c]) => { out.push({ uid: r.uid, ms: wallToMs(Date.parse(`${day}T20:00:00Z`)), pts: c?.[0] || 0 }); }));
  return out;
}
/** The table at an instant: game points of the games that started before it + the bonus and adjustments as they are now. Equal points share a rank. */
export function rankAtMs(rows, ledger, ms) {
  const sum = {};
  ledger.forEach((e) => { if (e.ms < ms) sum[e.uid] = (sum[e.uid] || 0) + e.pts; });
  const list = rows.map((r) => ({ uid: r.uid, name: r.name, pts: r2((sum[r.uid] || 0) + (r.bonus ?? 0) + (r.adjust ?? 0)) })).sort((a, b) => b.pts - a.pts || byName(a, b));
  return list.map((x) => ({ ...x, rank: 1 + list.filter((y) => y.pts > x.pts).length }));
}

const topOf = (list) => (list.length && list[0].pts > 0 && (list.length === 1 || list[0].pts > list[1].pts) ? list[0] : null); // a clear leader only

function monthLeaderAt(rows, monthKey, uptoDay) {
  const list = rows.map((r) => {
    let g = 0;
    Object.entries(r.byDay || {}).forEach(([day, c]) => { if (day.startsWith(monthKey) && day <= uptoDay) g += c[0] || 0; });
    return { uid: r.uid, name: r.name, pts: r2(g) };
  }).sort((a, b) => b.pts - a.pts || byName(a, b));
  return topOf(list);
}

export const MID_COMP = 'טורניר אמצע';
export const H2H_COMP = 'ראש בראש';
const STAGE_LABEL = { QF: 'רבע הגמר', SF: 'חצי הגמר', F: 'הגמר' };

/** The rows as they were at the end of `day`: only the game points of the days up to it. */
function rowsAt(rows, day) {
  return Object.fromEntries(rows.map((r) => [r.uid, { ...r, byDay: Object.fromEntries(Object.entries(r.byDay || {}).filter(([d]) => d <= day)) }]));
}
const clearLeader = (table) => (table.length >= 2 && table[0].pts > table[1].pts ? table[0] : null);

/** The leader of a group changed, and the closest fight for the last place that qualifies. table = ranked rows [{uid, name, pts}]. */
function groupFacts({ comp, group, before, after, advance }) {
  const out = [];
  const la = clearLeader(after);
  const lb = clearLeader(before);
  if (la && lb && la.uid !== lb.uid) out.push({ type: 'groupLeader', score: 60 + Math.min(10, la.pts - after[1].pts), comp, group, name: la.name, prev: lb.name });
  if (after.length > advance && after[advance - 1].pts > 0) {
    const gap = after[advance - 1].pts - after[advance].pts;
    if (gap <= 3) out.push({ type: 'bubble', score: 52 + (3 - Math.max(0, gap)) * 3, comp, group, name2: after[advance - 1].name, name3: after[advance].name, gap: Math.round(gap * 100) / 100 });
  }
  return out;
}
const best1 = (arr) => [...arr].sort((a, b) => b.score - a.score)[0];

/** The knockout facts: a stage that ended (the winners and the closest decision), the champion, a close pair in a running stage. The same for the mid-season
 *  tournament and Head to Head (both run the same bracket). A / B = the competition at the end of the week / at the end of the day before it. */
function knockoutFacts({ A, B, comp }) {
  const out = [];
  ['QF', 'SF', 'F'].forEach((s) => {
    const ps = Object.values(A.pairs).filter((x) => x.stage === s && x.a && x.b);
    if (A.over[s] && !B.over[s] && ps.length && ps.every((x) => x.winner)) {
      const info = ps.map((x) => { const w = x.winner === x.a.uid ? x.a : x.b; const l = w === x.a ? x.b : x.a; return { winner: w.name, loser: l.name, margin: Math.round(Math.abs(x.a.pts - x.b.pts) * 100) / 100 }; });
      const closest = [...info].sort((a, b) => a.margin - b.margin)[0];
      if (s === 'F') out.push({ type: 'champion', score: 100, comp, name: closest.winner, runner: closest.loser, margin: closest.margin });
      else out.push({ type: 'stageDone', score: 85, comp, stage: STAGE_LABEL[s], winners: info.map((i) => i.winner).join(', '), closest });
    } else if (A.status[s] === 'live' && ps.length) {
      const c = [...ps].filter((x) => x.a.pts + x.b.pts > 0).map((x) => ({ a: x.a.name, b: x.b.name, margin: Math.round(Math.abs(x.a.pts - x.b.pts) * 100) / 100 })).sort((a, b) => a.margin - b.margin)[0];
      if (c && c.margin <= 3) out.push({ type: 'pairLive', score: 55 + (3 - c.margin) * 2, comp, stage: STAGE_LABEL[s], a: c.a, b: c.b, margin: c.margin });
    }
  });
  return out;
}
const bestGroupFacts = (gs, out) => ['groupLeader', 'bubble'].forEach((ty) => { const f = best1(gs.filter((x) => x.type === ty)); if (f) out.push(f); });

/** Mid-season tournament: group leaders and the bubble while the group stage runs, who qualified, then the knockout facts. */
function midFacts({ mid, rows, bracketGames, weekLo, weekHi }) {
  const out = [];
  if (!mid?.groups || Object.values(mid.groups).flat().length === 0) return out;
  const dayBefore = addDaysToKey(weekLo, -1);
  const build = (day) => buildBracket({ groups: mid.groups, rowsByUid: rowsAt(rows, day), overrides: mid.overrides || {}, todayKey: day, games: bracketGames });
  const A = build(weekHi);
  const B = build(dayBefore);
  if (A.status.G === 'live') bestGroupFacts(Object.keys(A.tables).filter((g) => A.tables[g].table.length >= 2).flatMap((g) => groupFacts({ comp: MID_COMP, group: g, before: B.tables[g].table, after: A.tables[g].table, advance: 2 })), out);
  if (A.over.G && !B.over.G) out.push({ type: 'qualified', score: 95, comp: MID_COMP, names: Object.keys(A.tables).flatMap((g) => A.tables[g].table.slice(0, 2).map((r) => r.name)).join(', ') });
  out.push(...knockoutFacts({ A, B, comp: MID_COMP }));
  return out;
}

/**
 * Head to Head (shared/h2hCup.js): group leaders and the bubble in the group stage (4 advance) and in the round of 16 (2 advance), the players who are out after the
 * group stage, who goes to the knockout, then the knockout facts. cup = h2hTournament/cup (null / no groups / no dates = nothing to say).
 */
function cupFacts({ cup, rows, bracketGames, weekLo, weekHi }) {
  const out = [];
  if (!cup?.groups || Object.values(cup.groups).flat().length === 0) return out;
  const dayBefore = addDaysToKey(weekLo, -1);
  const build = (day) => buildCup({ cfg: cup, rowsByUid: rowsAt(rows, day), todayKey: day, games: bracketGames });
  const A = build(weekHi);
  const B = build(dayBefore);
  if (A.status.G === 'live') bestGroupFacts(CUP_GROUPS_1.filter((g) => A.tablesG[g].table.length >= 2).flatMap((g) => groupFacts({ comp: H2H_COMP, group: g, before: B.tablesG[g].table, after: A.tablesG[g].table, advance: CUP_ADVANCE_1 })), out);
  if (A.over.G && !B.over.G && A.out.length) out.push({ type: 'cupEliminated', score: 95, comp: H2H_COMP, out: A.out.length, stay: Object.values(A.groupsR).flat().length, names: A.out.map((r) => r.name).join(', ') });
  if (A.status.R === 'live') bestGroupFacts(CUP_GROUPS_2.filter((e) => A.tablesR[e].table.length >= 2).flatMap((e) => groupFacts({ comp: H2H_COMP, group: e, before: B.tablesR[e].table, after: A.tablesR[e].table, advance: CUP_ADVANCE_2 })), out);
  if (A.over.R && !B.over.R) out.push({ type: 'qualified', score: 95, comp: H2H_COMP, done: 'שלב שמינית הגמר', next: 'רבע הגמר', from: 'משמינית הגמר', names: CUP_GROUPS_2.flatMap((e) => A.tablesR[e].table.slice(0, 2).map((r) => r.name)).join(', ') });
  out.push(...knockoutFacts({ A, B, comp: H2H_COMP }));
  return out;
}

const KIND_RANK = { exact: 3, exactMargin: 2, tier: 1, winner: 0 };
const KIND_NOUN = { exact: 'תוצאה מדויקת', exactMargin: 'הפרש מדויק', tier: 'הפרש קרוב מאוד', winner: 'ניחוש נכון' };
const kindOf = (s) => (s.exact ? 'exact' : s.exactMargin ? 'exactMargin' : s.diffTier ? 'tier' : 'winner');


const heDay = (d) => new Intl.DateTimeFormat('he-IL', { weekday: 'long', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`));
const nightNameOf = (d) => heDay(d).replace('יום ', 'ליל '); // "ליל שני" = the night that starts on Monday evening
const MIN_WEEK_NIGHTS = 3; // a weekly low counts only for a player who played on 3+ nights of that period (a player who joined on Friday is not "the lowest week ever")

/**
 * Records of the season, from the per-game ledger [{uid, ms, pts}] (game points with the joker): a new record for ONE NIGHT, a new weekly high, a new weekly low, and a
 * "star of the week" (the clear winner of a period) who has won one before. The weekly facts exist only for a COMPLETE period (7 days, no night still open).
 * Players in `bad` (too many dice games) are not counted.
 */
function recordFacts({ rows, led, lo, hi, open, bad }) {
  const facts = [];
  const nameOf = Object.fromEntries(rows.map((r) => [r.uid, r.name]));
  if (led.length === 0) return facts;
  const sumBy = (entries, keyOf) => { // key -> uid -> {pts, nights:Set}
    const m = {};
    entries.forEach((e) => { const x = ((m[keyOf(e)] ||= {})[e.uid] ||= { uid: e.uid, name: nameOf[e.uid] || '', pts: 0, nights: new Set() }); x.pts = r2(x.pts + e.pts); x.nights.add(nightKeyOfMs(e.ms)); });
    return m;
  };
  const prior = led.filter((e) => e.ms < lo);
  const inWin = led.filter((e) => e.ms >= lo && e.ms < hi && !bad.has(e.uid));

  // a record for one night: the best night of this period against the best night of the season before it
  const flat = (m) => Object.entries(m).flatMap(([k, byUid]) => Object.values(byUid).map((x) => ({ ...x, night: k })));
  const prevNight = flat(sumBy(prior, (e) => nightKeyOfMs(e.ms))).sort((a, b) => b.pts - a.pts || a.night.localeCompare(b.night))[0];
  const bestNight = flat(sumBy(inWin.filter((e) => !open.has(nightKeyOfMs(e.ms))), (e) => nightKeyOfMs(e.ms))).sort((a, b) => b.pts - a.pts || a.night.localeCompare(b.night) || byName(a, b))[0];
  if (prevNight && prevNight.pts > 0 && bestNight && bestNight.pts > prevNight.pts) {
    facts.push({ type: 'dayRecord', score: 90, must: true, name: bestNight.name, pts: bestNight.pts, dayName: nightNameOf(bestNight.night), day: bestNight.night, prevPts: prevNight.pts, prevName: prevNight.name });
  }

  // the weekly facts: only for a complete period
  const complete = hi - lo >= WEEK_MS - 2 * HOUR && open.size === 0;
  if (!complete) return facts;
  const idxLo = weekIdxOf(lo);
  const curM = sumBy(inWin, () => 'cur').cur;
  if (!curM) return facts;
  const curList = Object.values(curM);
  const priorWeeks = sumBy(prior.filter((e) => weekIdxOf(e.ms) < idxLo), (e) => String(weekIdxOf(e.ms)));
  const prevAll = Object.entries(priorWeeks).flatMap(([idx, byUid]) => Object.values(byUid).map((x) => ({ ...x, idx: +idx })));

  // a weekly high
  const topNow = [...curList].sort((a, b) => b.pts - a.pts || byName(a, b))[0];
  const prevTop = [...prevAll].sort((a, b) => b.pts - a.pts || a.idx - b.idx)[0];
  if (topNow && prevTop && prevTop.pts > 0 && topNow.pts > prevTop.pts) {
    facts.push({ type: 'weekHigh', score: 88, must: true, name: topNow.name, pts: topNow.pts, prevPts: prevTop.pts, prevName: prevTop.name });
  }
  // a weekly low: not against the partial first period of the season, only players with enough nights
  const firstMs = led.reduce((m, e) => Math.min(m, e.ms), Infinity);
  const firstIdx = weekIdxOf(firstMs);
  const partialFirst = firstMs - weekStartMs(firstIdx) > 24 * HOUR;
  const fullPrev = prevAll.filter((x) => !(partialFirst && x.idx === firstIdx)).filter((x) => x.nights.size >= MIN_WEEK_NIGHTS);
  const lowList = curList.filter((x) => x.nights.size >= MIN_WEEK_NIGHTS);
  if (fullPrev.length && lowList.length) {
    const lowNow = Math.min(...lowList.map((x) => x.pts));
    const prevLow = [...fullPrev].sort((a, b) => a.pts - b.pts || a.idx - b.idx)[0];
    if (lowNow < prevLow.pts) {
      const who = lowList.filter((x) => x.pts === lowNow).sort(byName);
      facts.push({ type: 'weekLow', score: 80, must: true, name: who.map((x, i) => (i ? pre('ו', x.name) : x.name)).join(' '), count: who.length, pts: lowNow, prevPts: prevLow.pts, prevName: prevLow.name });
    }
  }
  // a star of the week (the clear winner of a period) who has already been one
  const winnerOf = (list) => { const l = list.filter((x) => x.pts > 0).sort((a, b) => b.pts - a.pts); return l.length && !(l[1] && l[1].pts === l[0].pts) ? l[0] : null; };
  const nowWin = winnerOf(curList);
  if (nowWin) {
    const earlier = Object.entries(priorWeeks).map(([idx, m]) => ({ idx: +idx, w: winnerOf(Object.values(m)) })).filter((x) => x.w && x.w.uid === nowWin.uid).map((x) => x.idx);
    if (earlier.length) facts.push({ type: 'weekStarRepeat', score: 66, must: true, name: nowWin.name, n: earlier.length + 1, pts: nowWin.pts, consecutive: earlier.includes(idxLo - 1) });
  }
  return facts;
}

/**
 * The facts of the week, best first: [{type, score, ...data}].
 * rows: points docs ({uid, name, byDay, bonus, adjust}); games: [{id, status, t1, t2, s1, s2, tipoffMs}] (counted games);
 * picksByGame: {gameId: {uid: {s1, s2, joker, autoFilled}}}; weekLo / weekHi = Israel day keys (inclusive).
 * unfinishedDays = day keys of the week that still have a game waiting / being played (no "star of the day" for them).
 * mid = midTournament/main, h2h = h2hTournament/cup (null = not set up: no facts about it), bracketGames = counted games [{dayKey, status}] (to know when a stage is over).
 */
export function computeFacts({ rows, games, picksByGame, scoring, weekLo, weekHi, loMs = null, hiMs = null, ledger = null, streaks = null, maxDice = MAX_DICE_GAMES, teamName = (a) => a, mid = null, h2h = null, bracketGames = [], unfinishedDays = [] }) {
  const facts = [];
  const lo = loMs ?? dayStartMs(weekLo); // the period: lo <= start of a game < hi (the screen passes Saturday 20:00 -> Saturday 20:00, or -> now)
  const hi = hiMs ?? dayStartMs(addDaysToKey(weekHi, 1));
  const led = ledger ?? ledgerFromByDay(rows);
  facts.push(...midFacts({ mid, rows, bracketGames, weekLo, weekHi }), ...cupFacts({ cup: h2h, rows, bracketGames, weekLo, weekHi }));

  const monthKey = weekHi.slice(0, 7);
  const dayBefore = addDaysToKey(weekLo, -1);
  if (dayBefore.startsWith(monthKey)) {
    const mAfter = monthLeaderAt(rows, monthKey, weekHi);
    const mBefore = monthLeaderAt(rows, monthKey, dayBefore);
    if (mAfter && mBefore && mAfter.uid !== mBefore.uid) facts.push({ type: 'monthLeader', score: 70, name: mAfter.name, prev: mBefore.name, month: monthKey });
  }

  // ---- the period's games, scored ----
  const week = games
    .filter((g) => g.status === 'finished' && Number.isInteger(g.s1) && Number.isInteger(g.s2) && g.tipoffMs && picksByGame[g.id])
    .filter((g) => g.tipoffMs >= lo && g.tipoffMs < hi)
    .sort((a, b) => a.tipoffMs - b.tipoffMs);
  // players with too many games filled by the dice are not counted at all (no points, streaks, stars, jokers or rank facts for them)
  const diceBy = {};
  week.forEach((g) => Object.entries(picksByGame[g.id]).forEach(([uid, p]) => { if (p?.autoFilled) diceBy[uid] = (diceBy[uid] || 0) + 1; }));
  const bad = new Set(Object.keys(diceBy).filter((u) => diceBy[u] > maxDice));
  const nameOf = Object.fromEntries(rows.map((r) => [r.uid, r.name]));
  const per = {}; // uid -> {pts, manual, exact, unique, seq: [true/false...]}
  const hardCandidates = [];
  const jokers = [];
  const dayTable = {}; // day -> uid -> {pts, exact, unique, games: [{id, pts, joker, winnerCorrect}]}
  const gameMeta = {}; // gameId -> {label, pct, k, n}
  week.forEach((g) => {
    const picks = Object.entries(picksByGame[g.id]).map(([uid, p]) => ({ uid, p, joker: !!p.joker }));
    const res = scoreGamePicks({ game: { ...g, status: 'finished' }, picks, scoring });
    const real = picks.filter(({ uid, p }) => !p.autoFilled && !bad.has(uid));
    const correct = real.filter(({ uid }) => res[uid]?.winnerCorrect);
    const pct = real.length ? correct.length / real.length : 1;
    const label = `${teamName(g.t1)} נגד ${teamName(g.t2)}`;
    const day = nightKeyOfMs(g.tipoffMs); // the night: evening games and the ones after midnight are together
    gameMeta[g.id] = { label, pct, k: correct.length, n: real.length };
    picks.forEach(({ uid, p, joker }) => {
      const s = res[uid];
      if (!s || bad.has(uid)) return;
      const dd = ((dayTable[day] ||= {})[uid] ||= { pts: 0, exact: 0, unique: 0, games: [] });
      dd.pts += s.pts; if (s.exact) dd.exact += 1; if (s.uniquePts > 0) dd.unique += 1;
      dd.games.push({ id: g.id, pts: s.pts, joker, winnerCorrect: !!s.winnerCorrect });
      const x = (per[uid] ||= { pts: 0, manual: 0, exact: 0, unique: 0, seq: [] });
      x.pts += s.pts;
      if (!p.autoFilled) {
        x.manual += 1; x.seq.push(!!s.winnerCorrect);
        if (s.exact) x.exact += 1;
        if (s.uniquePts > 0) x.unique += 1;
        if (joker) jokers.push({ uid, name: nameOf[uid] || p.name || '', pts: s.pts, label, pct });
      }
    });
    if (real.length >= 6 && correct.length >= 1 && correct.length <= 2) { // a hard game: only one or two players (not counting the dice) got the winner right
      const heroes = correct.map(({ uid }) => ({ uid, s: res[uid] })).sort((a, b) => KIND_RANK[kindOf(b.s)] - KIND_RANK[kindOf(a.s)] || b.s.pts - a.s.pts || String(a.uid).localeCompare(String(b.uid)));
      const h = heroes[0];
      hardCandidates.push({ type: 'hardGame', must: true, score: 60 + (3 - correct.length) * 10 + KIND_RANK[kindOf(h.s)] * 5, name: nameOf[h.uid] || '', others: heroes.slice(1).map((x) => nameOf[x.uid] || '').join(' ו'), game: label, k: correct.length, n: real.length, kind: kindOf(h.s), kindNoun: KIND_NOUN[kindOf(h.s)] });
    }
  });
  facts.push(...[...hardCandidates].sort((a, b) => b.score - a.score).slice(0, 2)); // the two hardest games

  // ---- the star of every night: a clear winner of the night's points (a night = noon to noon, the evening games included) ----
  const open = new Set(unfinishedDays); // night keys that still have a game waiting / being played
  const dayNameOf = nightNameOf;
  const nightEntries = Object.entries(dayTable).filter(([d]) => !open.has(d)).flatMap(([day, byUid]) => {
    const list = Object.entries(byUid).map(([uid, x]) => ({ uid, day, name: nameOf[uid] || '', pts: r2(x.pts) })).sort((a, b) => b.pts - a.pts || byName(a, b));
    return list.map((x) => ({ ...x, lead: r2(x.pts - (list.find((y) => y.uid !== x.uid)?.pts ?? 0)) }));
  });
  const stars = Object.entries(dayTable).filter(([d]) => !open.has(d)).map(([day, byUid]) => {
    const list = Object.entries(byUid).map(([uid, x]) => ({ uid, ...x })).filter((x) => x.pts > 0).sort((a, b) => b.pts - a.pts || String(a.uid).localeCompare(String(b.uid)));
    if (list.length === 0 || (list[1] && list[1].pts === list[0].pts)) return null; // a tie at the top: no single star
    return { day, uid: list[0].uid, name: nameOf[list[0].uid] || '', pts: r2(list[0].pts), lead: r2(list[0].pts - (list[1]?.pts ?? 0)) };
  }).filter(Boolean);
  const specialOf = (s) => { // a joker that paid, or a hit in a hard game, behind the star's night
    const mine = dayTable[s.day][s.uid].games;
    const jk = mine.filter((x) => x.joker && x.pts > 0).sort((a, b) => b.pts - a.pts)[0];
    const hd = mine.filter((x) => x.winnerCorrect && gameMeta[x.id].n >= 6 && gameMeta[x.id].k <= 2).sort((a, b) => gameMeta[a.id].k - gameMeta[b.id].k)[0];
    if (!jk && !hd) return null;
    const jt = jk ? `ג׳וקר של ${r2(jk.pts)} נקודות על ${gameMeta[jk.id].label}` : '';
    const ht = hd ? `פגיעה במשחק הקשה ${gameMeta[hd.id].label} (${gameMeta[hd.id].k} מתוך ${gameMeta[hd.id].n} צדקו)` : '';
    return { kind: jk && hd ? 'both' : jk ? 'joker' : 'hard', reason: jk && hd ? `${jt} ו${ht}` : jt || ht };
  };
  const recNight = [...nightEntries].sort((a, b) => b.pts - a.pts || b.lead - a.lead || a.day.localeCompare(b.day) || byName(a, b))[0]; // the most points in ONE night of the period (a tie is told as a tie)
  if (recNight && recNight.pts >= 10) {
    const tied = nightEntries.filter((x) => x.day === recNight.day && x.pts === recNight.pts); // co-leaders of the same night
    const names = [...new Set(tied.map((x) => x.name))];
    facts.push({ type: 'nightRecord', must: true, score: 62 + Math.min(10, Math.round(recNight.lead / 3)), name: names.map((n, i) => (i ? pre('ו', n) : n)).join(' '), pts: recNight.pts, lead: tied.length > 1 ? 0 : recNight.lead, dayName: dayNameOf(recNight.day), day: recNight.day, reason: tied.length > 1 ? '' : specialOf(recNight)?.reason || '' });
  }
  if (stars.length) {
    const other = stars.filter((s) => !recNight || s.day !== recNight.day).map((s) => ({ s, sp: specialOf(s) })).filter((x) => x.sp).sort((a, b) => b.s.pts - a.s.pts)[0];
    if (other) facts.push({ type: 'starSpecial', score: 58 + (other.sp.kind === 'both' ? 6 : 0), name: other.s.name, pts: other.s.pts, dayName: dayNameOf(other.s.day), day: other.s.day, kind: other.sp.kind, reason: other.sp.reason });
    const byStar = {};
    stars.forEach((s) => { (byStar[s.uid] ||= []).push(s); });
    const rep = Object.values(byStar).filter((a) => a.length >= 2).sort((a, b) => b.length - a.length || b.reduce((x, s) => x + s.pts, 0) - a.reduce((x, s) => x + s.pts, 0))[0]; // nobody twice = no such fact
    if (rep) facts.push({ type: 'repeatStar', must: true, score: 50 + rep.length * 8, name: rep[0].name, n: rep.length, dayNames: rep.map((s) => dayNameOf(s.day)).join(', ') });
  }

  facts.push(...recordFacts({ rows, led, lo, hi, open, bad }));

  const people = Object.entries(per).map(([uid, x]) => ({ uid, name: nameOf[uid] || '', ...x }));
  const mvp = [...people].sort((a, b) => b.pts - a.pts || byName(a, b))[0];
  if (mvp && mvp.pts > 0) facts.push({ type: 'mvp', must: true, score: 55, name: mvp.name, pts: r2(mvp.pts) });
  const ghost = [...people].filter((p) => p.manual >= 3 && (!mvp || p.uid !== mvp.uid)).sort((a, b) => a.pts - b.pts || byName(a, b))[0];
  if (ghost && mvp && ghost.pts < mvp.pts) facts.push({ type: 'ghost', must: true, score: 35, name: ghost.name, pts: r2(ghost.pts) });

  const run = (seq, v) => { let m = 0; let c = 0; seq.forEach((x) => { c = x === v ? c + 1 : 0; m = Math.max(m, c); }); return m; };
  // the longest run that is still alive in the period or ends in it: it may have started BEFORE the period (the whole run is counted). streaks = {uid: [{ms, w}]} real picks of the season.
  const seasonRun = (uid, v) => {
    let best = 0; let c = 0; let alive = false;
    [...(streaks[uid] || [])].filter((e) => e.ms < hi).sort((a, b) => a.ms - b.ms).forEach((e) => {
      if (!!e.w === v) { c += 1; if (e.ms >= lo) alive = true; if (alive) best = Math.max(best, c); } else { c = 0; alive = false; }
    });
    return best;
  };
  const runOf = (p, v) => (streaks ? seasonRun(p.uid, v) : run(p.seq, v));
  const runners = streaks ? rows.filter((r) => !bad.has(r.uid)).map((r) => ({ uid: r.uid, name: r.name, seq: [] })) : people;
  const hot = runners.map((p) => ({ ...p, n: runOf(p, true) })).sort((a, b) => b.n - a.n || byName(a, b))[0];
  if (hot && hot.n >= 3) facts.push({ type: 'hotStreak', must: true, score: 40 + hot.n * 6, name: hot.name, n: hot.n });
  const cold = runners.map((p) => ({ ...p, n: runOf(p, false) })).sort((a, b) => b.n - a.n || byName(a, b))[0];
  if (cold && cold.n >= 3) facts.push({ type: 'coldStreak', must: true, score: 35 + cold.n * 5, name: cold.name, n: cold.n });

  const win = [...jokers].sort((a, b) => b.pts - a.pts)[0];
  if (win && win.pts >= 10) facts.push({ type: 'jokerWin', must: true, score: 45, name: win.name, pts: r2(win.pts), game: win.label });
  const fail = [...jokers].filter((j) => j.pts === 0).sort((a, b) => b.pct - a.pct || byName(a, b))[0];
  if (fail) facts.push({ type: 'jokerFail', score: 40 + Math.round(fail.pct * 20), name: fail.name, game: fail.label });

  const exactKing = [...people].sort((a, b) => b.exact - a.exact || byName(a, b))[0];
  if (exactKing && exactKing.exact >= 2) facts.push({ type: 'exactKing', score: 35 + exactKing.exact * 5, name: exactKing.name, n: exactKing.exact });
  const wolf = [...people].sort((a, b) => b.unique - a.unique || byName(a, b))[0];
  if (wolf && wolf.unique >= 2) facts.push({ type: 'loneWolf', score: 35 + wolf.unique * 5, name: wolf.name, n: wolf.unique });

  // ---- the table at the end of the period: the top 3, and the biggest climb and fall (players with too many dice games are not counted) ----
  const before = rankAtMs(rows, led, lo);
  const after = rankAtMs(rows, led, hi);
  const fine = (x) => !bad.has(x.uid);
  const was = new Map(before.map((x) => [x.uid, x.rank]));
  const moves = after.filter(fine).map((a) => ({ uid: a.uid, name: a.name, from: was.get(a.uid), to: a.rank })).filter((m) => m.from).map((m) => ({ ...m, delta: m.from - m.to }));
  const up = [...moves].sort((a, b) => b.delta - a.delta || a.to - b.to || byName(a, b))[0];
  if (up && up.delta >= 2) facts.push({ type: 'climber', must: true, score: 30 + up.delta * 4, ...up });
  const down = [...moves].sort((a, b) => a.delta - b.delta || b.to - a.to || byName(a, b))[0];
  if (down && down.delta <= -2) facts.push({ type: 'faller', must: true, score: 25 + -down.delta * 4, ...down, drop: -down.delta });
  const leaderBefore = topOf(before.filter(fine));
  const leaderAfter = topOf(after.filter(fine));
  if (leaderBefore && leaderAfter && leaderBefore.uid !== leaderAfter.uid) facts.push({ type: 'leaderChange', score: 100, name: leaderAfter.name, prev: leaderBefore.name });
  const aTop = after.filter(fine).slice(0, 3);
  const bTop = before.filter(fine).slice(0, 3);
  if (aTop.length === 3 && aTop[0].pts > 0) {
    const ids = (l) => l.map((x) => x.uid);
    const hadTable = bTop.some((x) => x.pts > 0);
    const same = ids(bTop).join() === ids(aTop).join();
    const entered = aTop.filter((x) => !ids(bTop).includes(x.uid)).map((x) => x.name);
    const left = bTop.filter((x) => !ids(aTop).includes(x.uid)).map((x) => x.name);
    const list = `${aTop[0].name} (${aTop[0].pts}), ${aTop[1].name} (${aTop[1].pts}) ${pre('ו', aTop[2].name)} (${aTop[2].pts})`;
    const moveText = !hadTable ? '' : same ? 'אין שינוי בהרכב ובסדר של השלישייה מתחילת התקופה.'
      : [entered.length ? `נכנסו לשלישייה: ${entered.join(', ')}.` : '', left.length ? `יצאו ממנה: ${left.join(', ')}.` : '', entered.length === 0 ? 'הסדר בתוך השלישייה התחלף.' : ''].filter(Boolean).join(' ');
    facts.push({ type: 'top3', must: true, score: 92, name: aTop[0].name, names: aTop.map((x) => x.name), list, changed: hadTable && !same, moveText });
  }

  return facts.sort((a, b) => b.score - a.score);
}

/** Up to `max` facts (10): the best ones, nobody in more than three of them (so the text is not about one person only); the mid-season tournament and Head to Head are
 *  always mentioned when there is something to say about them (the best fact of each first, at most two facts of each). */
export function selectFacts(facts, max = MAX_FACTS) {
  const used = {};
  const out = [];
  const take = (f) => {
    if (out.includes(f)) return;
    const cap = f.must ? 5 : 3; // the facts the owner asked for are told even when the same name is in several of them
    const names = [f.name, f.prev].filter(Boolean);
    if (names.some((n) => (used[n] || 0) >= cap)) return;
    names.forEach((n) => { used[n] = (used[n] || 0) + 1; });
    out.push(f);
  };
  facts.filter((f) => f.must).forEach(take); // stars of the nights, records, the top, streaks, hard games, the best joker: always told
  [MID_COMP, H2H_COMP].forEach((c) => { const f = facts.find((x) => x.comp === c); if (f) take(f); });
  facts.forEach((f) => {
    if (out.length >= max || out.includes(f) || f.must) return;
    if (f.comp && out.filter((x) => x.comp === f.comp).length >= 2) return;
    take(f);
  });
  return out.sort((a, b) => b.score - a.score);
}

// ---- the texts: metaphors from different worlds; no verb is about a person (the app does not know who is a he or a she) ----
const T = {
  climber: [
    (f) => `זינוק השבוע: ${f.name}, ${f.delta}+ מקומות (מ-${f.from} ל-${f.to}). בבורסה קוראים לזה "מניית צמיחה", ובשאר העולם: "מאיפה הניחושים האלה?"`,
    (f) => `טיפוס אוורסט: ${f.name} מהמקום ה-${f.from} ל-${f.to}. החמצן דליל, אבל הנוף מהפסגה כבר מתחיל להיראות.`,
    (f) => `אפקט הרקטה: ${f.name}, ${f.from}→${f.to}. בנאס"א מחפשים את מגרש השיגור, ובטבלה שואלים איך זה נעשה.`,
  ],
  faller: [
    (f) => `נפילה חופשית אצל ${f.name}: ${f.drop} מקומות למטה (${f.from}→${f.to}). אפילו הטיטניק עשה פחות רעש בדרך למטה.`,
    (f) => `דוח מזג אוויר: סערה מעל ${f.name}. ${f.drop} מקומות למטה (${f.from}→${f.to}). מומלץ להצטייד במטרייה ובניחושים חדשים.`,
    (f) => `${f.name}: מינוס ${f.drop} מקומות (${f.from}→${f.to}). נראה שהמחשב של הניחושים עשה אתחול בלי לשמור.`,
  ],
  leaderChange: [
    (f) => `החלפת שלטון: ${f.name} על כס הטבלה. אצל ${f.prev} עדיין מחפשים את הכתר מתחת לספה.`,
    (f) => `הדחה בשידור חי: ${f.name} מאחורי ההגה בראש הטבלה. אצל ${f.prev} בודקים בראי אם זה באמת קרה.`,
    (f) => `מלחמת כיסאות: הכיסא הראשון התפנה, ${pre('ו', f.name)} הגיע אליו קודם. ${pre('ל', f.prev)} נשארה כרית לנחמה.`,
  ],
  monthLeader: [
    (f) => `בראש מרוץ אלוף החודש (${f.monthName}): ${f.name}. עוד מוקדם לפתוח שמפניה, אבל לא מוקדם להזמין כוסות.`,
    (f) => `מרוץ אלוף החודש (${f.monthName}): ${f.name} בחזית, ${f.prev} במקום שני. זה טור דה פראנס, רק בלי האופניים.`,
  ],
  mvp: [
    (f) => `ה-MVP של השבוע: ${f.name} עם ${f.pts} נקודות. בהוליווד כבר מדפיסים כרטיסים לטקס האוסקר.`,
    (f) => `מלך השבוע: ${f.name}, ${f.pts} נקודות. כשהשאר מחפשים ניחושים בגוגל, אצל ${f.name} הכול נפתח בכרטיסייה השנייה.`,
    (f) => `${f.pts} נקודות אצל ${f.name} השבוע. פיזיקאים בודקים אם זה ניחוש או כבר פיזיקה קוונטית.`,
  ],
  ghost: [
    (f) => `רוח הרפאים של השבוע: ${f.name}, ${f.pts} נקודות. הנוכחות הורגשה בעיקר בקור שבחדר.`,
    (f) => `${f.pts} נקודות ${pre('ל', f.name)}. אפילו רובוט שואב שנתקע מתחת למיטה צבר יותר.`,
  ],
  hotStreak: [
    (f) => `רצף חם: ${f.n} פגיעות ברצף אצל ${f.name}. בקזינו בלאס וגאס כבר מבקשים תעודת זהות.`,
    (f) => `${f.n} ניחושים נכונים ברצף של ${f.name}. אפילו שעון שוויצרי טועה לפעמים.`,
    (f) => `מכונת קפה בלי תקלות: ${f.name}, ${f.n} פגיעות רצופות. גם הברמן הפסיק לשאול "מה הסוד?".`,
  ],
  coldStreak: [
    (f) => `${f.n} החטאות ברצף אצל ${f.name}. כשהמצפן מצביע דרומה ומנסים צפונה, זו לא תקלה, זו אסטרטגיה.`,
    (f) => `רצף הפספוסים של ${f.name}: ${f.n}. אפילו שעון מקולקל מדייק פעמיים ביום, וזה עוד לא קרה.`,
    (f) => `משרד הבריאות מזהיר: ${f.n} פספוסים רצופים אצל ${f.name}. מומלץ מנוחה, מים וניחוש הפוך.`,
  ],
  hardGame: [
    (f) => `במשחק הקשה ${f.game} רק ${f.k} מתוך ${f.n} ניחשו את המנצח: ${f.name}${f.others ? ` ו${f.others}` : ''}. ${f.name} עשה את זה עם ${f.kindNoun}. בלי כדור בדולח, רק אינסטינקט של חתול.`,
    (f) => `${f.game}: ${f.k} מתוך ${f.n} צדקו (${f.name}${f.others ? ` ו${f.others}` : ''}), ו${f.name} עם ${f.kindNoun}. נראה שיש נוסטרדמוס בלוח התוצאות.`,
    (f) => `פצצה ב${f.game}: ${f.n - f.k} מתוך ${f.n} נפלו בפח, ורק ${f.name}${f.others ? ` ו${f.others}` : ''} ראו את זה בא. אצל ${f.name} זה הגיע עם ${f.kindNoun}.`,
  ],
  jokerFail: [
    (f) => `הג׳וקר של ${f.name} על ${f.game} נחת על אפס. אפילו קוסם עם כובע ריק מוציא ארנב.`,
    (f) => `ג׳וקר שהפך לבדיחה: על ${f.game} הונח הג׳וקר של ${f.name}, והתוצאה: אפס כפול שתיים.`,
  ],
  jokerWin: [
    (f) => `ג׳וקר של זהב: ${f.pts} נקודות מ${f.game} אצל ${f.name}. זה כבר לא ניחוש, זו הנפקה בבורסה.`,
    (f) => `הג׳וקר של ${f.name} על ${f.game} הניב ${f.pts} נקודות. ככה נראית תשואה עם חיוך של בנקאי.`,
  ],
  exactKing: [
    (f) => `מלך המדויקות: ${f.name}, ${f.n} תוצאות מדויקות. אצל ${f.name} כנראה יש כדור בדולח, או שזה רק מזל.`,
    (f) => `${f.n} תוצאות מדויקות אצל ${f.name} השבוע. אפילו מחשב-על היה מבקש הסבר.`,
  ],
  loneWolf: [
    (f) => `זאב בודד של השבוע: ${f.name}, ${f.n} פגיעות ייחודיות. כשכל העדר הולך שמאלה, יש מי שפשוט שומע שיר אחר.`,
    (f) => `${f.n} פגיעות ייחודיות אצל ${f.name}: מי שהולך לבד מגיע לפעמים ראשון, ולפעמים לבד.`,
  ],
};
// a second sentence for every fact (any variant of the first sentence can be followed by any of these): the text is about twice as long as with the first sentence only
const E = {
  climber: ['בינתיים בתחתית מסתכלים למעלה ושואלים אם יש שם עוד מקום, או לפחות חדר עם נוף.', 'אם זה היה פורמולה 1, כבר היו בודקים מי החליף את המנוע באמצע המירוץ.', 'בעמדות האחוריות כבר מתחילים לתכנן מבצע שחזור: איך עושים בדיוק את זה.'],
  faller: ['כל נדנדה עולה ויורדת, והשאלה היא רק מתי תתהפך הכף.', 'בשוק ההון מציעים דרך חזרה אחת: לקנות בנמוך ולנחש בגבוה.', 'ימים כאלה הם החימום לקאמבק, והמרק של הקאמבק עוד על האש.'],
  leaderChange: ['בכתר הזה אין ביטוח, אין חגורה ואין תקופת הסתגלות.', 'היסטוריונים כבר מתעדים את התקופה, והאופוזיציה כבר מנסחת עצומה.', 'מי שישב פעם על כס יודע שהוא חם, בעיקר כשנשמעים מאחור צעדים.'],
  monthLeader: ['החודש עוד ארוך, והמרתון הזה לא מוכרע בקילומטר הראשון.', 'עוד לפנינו מהמורות, כולל כמה משחקי הפתעה שאף אחד לא הזמין.', 'אצל המתחרים כבר מכינים תוכנית פעולה, תוכנית חלופית וקפה.'],
  mvp: ['אפשר להתחיל לפנות מקום על המדף: הגביע הזה כבר מרגיש בבית.', 'המתחרים מבקשים בדיקת סמים, וגוגל מבקש הסבר.', 'השאלה היא לא אם זה מזל, אלא איזה סוג של מזל.'],
  ghost: ['בינתיים אין סיבה להיסחף: גם לירח יש צד אפל, והוא נראה מצוין בשבוע הבא.', 'מי שמצפה לקאמבק מוזמן להתחיל לתכנן אותו מוקדם.', 'הטבלה זוכרת הכול, אבל לפחות היא סלחנית.'],
  hotStreak: ['הניחושים עובדים כמו שעון, ועוד לא ברור איזה שעון.', 'הקהל עוצר נשימה ובודק אם אפשר להזמין את אותו הדבר.', 'ברצף כזה אסור להתעטש, ולבדוק את הנעליים מומלץ.'],
  coldStreak: ['ברוח הספורט, שבועות כאלה בונים אופי, בעיקר כשהטבלה צופה.', 'אין מה לדאוג: גם הטיטניק התחיל כשיט מפואר.', 'זה הזמן להחליף שיטה, כובע, או לפחות מזל.'],
  hardGame: ['השאר התפזרו בבלבול, ובטבלה נפתח פער מכובד.', 'זה מהמקרים שבהם אפילו האנליסטים באולפן שותקים לרגע.', 'המחשב הרשמי מחכה לעוד נתונים לפני שיכריז אם זה כישרון או מזל.'],
  jokerFail: ['ככה זה בקזינו: הכפלה של כלום נשארת כלום, גם כשעושים אותה בהתלהבות.', 'הג׳וקר שמר על ההבטחה: הוא אכן הכפיל, בדיוק את מה שהיה.', 'נותר לקוות שהג׳וקר הבא יגיע עם חוברת הוראות.'],
  jokerWin: ['אחרי רווח כזה, הבנקים כבר שוקלים להציע משכנתא.', 'בבורסה זה נקרא "כניסה מושלמת", ובשולחן הקלפים: "ידיים טובות".', 'המתחרים התחילו לקרוא ספרות על ניהול סיכונים.'],
  exactKing: ['כדאי לבדוק את הטבלה, ואולי גם את הכוכבים.', 'מדויקות כזאת מעוררת קנאה, ובקרוב גם בקשות להסבר.', 'הדיוק הזה הוא כבר סוג של מקצוע.'],
  loneWolf: ['בטבלה אומרים: מי שפונה שמאלה כשכולם פונים ימינה, או מנצח או מגלה דרך חדשה.', 'בעולם הטבע זאב בודד מקבל פרק משלו, ובטבלה הוא מקבל נקודות.', 'העדר ימשיך ללכת, והזאב ימשיך לשמוע מוזיקה אחרת.'],
};
// and a closing line (a third sentence): together with the fact and the second sentence the text is about twice as long as the first version
const C = {
  climber: ['הדרך למעלה זרועה בניחושים טובים, וההרשמה למסלול עדיין פתוחה.', 'בקצב כזה, האוויר בפסגה כבר מתחיל להיות מוכר.', 'מהנדסי הפיזיקה מתלבטים אם זה כוח משיכה הפוך או פשוט מזל מתוחכם.'],
  faller: ['בינתיים מומלץ לאחוז בחגורה ולא לעצור לצלם.', 'כוח המשיכה פועל בכל מקרה, אבל הנחיתה עוד לא נקבעה.', 'גם סלע שמתגלגל מהר מגיע בסוף לעמק, ושם יש נוף יפה.'],
  leaderChange: ['בחדשות קוראים לזה שינוי כיוון, ובטבלה קוראים לזה שבוע.', 'הפרשנים כבר ציינו שהקרב על הכס רק התחיל ואין לו שופט אחד.', 'מי שעוד לא התאושש יכול להתנחם בכך שכל כס הוא זמני, כמו חניה בתל אביב.'],
  monthLeader: ['ברמת המרתון, עוד לא עברו את תחנת המים הראשונה.', 'כל נקודה חשובה, וגם כל ניחוש שנשכח להזין.', 'כדאי לקרוא את החוקים, ולא רק את הטבלה.'],
  mvp: ['בכדורסל אמיתי כבר היו תולים חולצה בתקרה, כאן מסתפקים בכמה לייקים.', 'הטבלה מתייפחת מהתרגשות, והמחשבון עדיין מנסה לעכל.', 'כשכולם רק מנחשים, כאן נראה שיש תוכנית עבודה ומחברת.'],
  ghost: ['זה לא סוף העולם, זה בסך הכול סוף שבוע.', 'בית הקפה עדיין פתוח, והטבלה עדיין זמינה.', 'מי שרוצה לעודד מוזמן לשלוח ניחוש או שניים לעזרה ראשונה.'],
  hotStreak: ['הבורסה מדווחת על ביקוש גבוה למניה הזאת ועל חוסר בהסברים.', 'בפורמולה 1 קוראים לזה "פול פוזישן", כאן קוראים לזה "שבוע טוב".', 'כל מי שמסתכל על הנתונים כבר שוקל לשנות את שיטת הניחושים שלו.'],
  coldStreak: ['הקהל מעודד מהיציע, ולפעמים אפילו מנסה לשלוח הוראות מהספה.', 'כל קבוצה חזקה מכירה את המשחק שאחרי השבוע הרע, והוא תמיד טוב יותר.', 'בינתיים הטבלה ממשיכה לצחוק בקול נמוך, כמו בספרייה.'],
  hardGame: ['ככה נראה ניחוש שמגיע מהבטן ולא מהאקסל.', 'הרוב צדק על הנייר, והמציאות החליטה אחרת.', 'עיתונאי הספורט עדיין כותבים את הכותרת, והיא נראית כמו סימן שאלה.'],
  jokerFail: ['המסקנה: ג׳וקר הוא כלי חזק, אבל הוא פועל רק עם חומר גלם.', 'אפילו בסיפורי אגדות הקסם עובד רק כשיש מה לקסום.', 'בהצלחה לג׳וקר הבא, שיבוא עם ביטוח.'],
  jokerWin: ['ככה נראה חשבון בנק אחרי הימור נכון, גם אם החשבון הוא נקודות.', 'המתחרים בוחנים ברצינות להחזיק ג׳וקר בכיס האחורי לעוד שבוע.', 'המזל מעיר שהוא רק הגיע לביקור, והמיומנות מעירה שהיא גרה כאן.'],
  exactKing: ['האם יש לזה הסבר מדעי? כנראה. האם הוא מעניין? פחות.', 'השופט נראה מוטרד, והכדור נראה מבולבל.', 'בקצב כזה כדאי לבדוק שמפתחות המכונית לא נעלמים.'],
  loneWolf: ['העדר כבר שואל אם אפשר להיות מאושרים בלי להסכים עם כולם.', 'ההליכה לבד הולכת טוב, בעיקר כשהמפה נמצאת בכיס.', 'יש מי שמכנה את זה אינדיבידואליזם, ויש מי שקורא לזה פשוט מזל.'],
};
// the two tournaments (f.comp = "טורניר אמצע" / "ראש בראש"; the same sentences serve both)
Object.assign(T, {
  groupLeader: [
    (f) => `${cn(f.comp)}, בית ${f.group}: חילופי שלטון, ${pre('ו', f.name)} בראש הטבלה. אצל ${f.prev} בודקים איפה נשאר המושב הקדמי.`,
    (f) => `בית ${f.group} ב${cn(f.comp)} החליף מנהיג: ${f.name} במקום הראשון, ואצל ${f.prev} שוב מתחילים לרדוף.`,
    (f) => `סערה בבית ${f.group} (${cn(f.comp)}): ${f.name} בצמרת, ${pre('ו', f.prev)} בצל. כך נראה פלייאוף שעוד רק התחיל להתחמם.`,
  ],
  bubble: [
    (f) => `בבית ${f.group} ב${cn(f.comp)} המאבק על הכרטיס האחרון: ${f.name2} על הקו, ${pre('ו', f.name3)} ממש בעקבותיו, ${f.gap} נקודות ביניהם.`,
    (f) => `${f.gap} נקודות מפרידות בבית ${f.group} (${cn(f.comp)}) בין מי שעולה לבין מי שנשאר בחוץ: ${f.name2} ו${f.name3}.`,
    (f) => `בית ${f.group}: ${f.name2} מול ${f.name3} על המקום האחרון בנוקאאוט של ${cn(f.comp)}, פער של ${f.gap} נקודות.`,
  ],
  qualified: [
    (f) => `${cn(f.comp)}: ${f.done || 'שלב הבתים'} נגמר, והעולים ל${f.next || 'רבע הגמר'} הם ${f.names}. מי שנשאר בחוץ מוזמן לראות את הנוקאאוט מהיציע, עם פופקורן.`,
    (f) => `נחתם ${f.done || 'שלב הבתים'} ב${cn(f.comp)}, ול${f.next || 'רבע הגמר'} מגיעים: ${f.names}. שמונה שמות, שמונה ביטחונות, ואיש לא יודע מי יתפרק ראשון.`,
    (f) => `השמונה שעלו ${f.from || 'מהבתים'} ב${cn(f.comp)}: ${f.names}. לשאר שמור כבוד, ולפעמים גם תקווה לשנה הבאה.`,
  ],
  stageDone: [
    (f) => `${f.stage} ב${cn(f.comp)} הסתיים. המעפילים: ${f.winners}. ההכרעה הצמודה ביותר: ${f.closest.winner} מול ${f.closest.loser}, הפרש של ${f.closest.margin} נקודות.`,
    (f) => `נסגר ${f.stage} ב${cn(f.comp)}. עוברים הלאה: ${f.winners}. הצמוד מכולם: ${f.closest.winner} על ${f.closest.loser}, ${f.closest.margin} נקודות.`,
    (f) => `הדלת של ${f.stage} ב${cn(f.comp)} נסגרה אחרי ${f.winners}. בין ${f.closest.winner} לבין ${f.closest.loser} החליטו ${f.closest.margin} נקודות בלבד.`,
  ],
  champion: [
    (f) => `אלוף ${cn(f.comp)} הוא ${f.name}, אחרי גמר מול ${f.runner} שהוכרע בהפרש של ${f.margin} נקודות.`,
    (f) => `הכתר של ${cn(f.comp)} עבר ${pre('ל', f.name)}, אחרי גמר מול ${f.runner} שהסתיים ב-${f.margin} נקודות הפרש.`,
    (f) => `${cn(f.comp)}: ${f.name} הוא האלוף. ${f.runner} במקום השני, והפער ${f.margin} נקודות, שאפשר לתלות בסלון או לשכוח.`,
  ],
  pairLive: [
    (f) => `${f.stage} ב${cn(f.comp)}: ${f.a} מול ${f.b}, והפער ${f.margin} נקודות בלבד. זה צמוד כמו בגד אחרי כביסה.`,
    (f) => `קרב צמוד ב${cn(f.comp)} (${f.stage}): ${f.a} ${pre('ו', f.b)} מופרדים ב-${f.margin} נקודות.`,
    (f) => `${f.margin} נקודות מפרידות בין ${f.a} לבין ${f.b} ב${f.stage} של ${cn(f.comp)}.`,
  ],
});
Object.assign(E, {
  groupLeader: ['בבית הזה כל נקודה שווה כמו כרטיס נסיעה בשעת עומס.', 'הקרב על שתי המשבצות הראשונות כבר נראה כמו משחק כיסאות מוזיקליים.', 'יש כבר מי שחושב על התרחיש הגרוע: להיות שלישי בשבוע הלא נכון.'],
  bubble: ['זה בדיוק המצב שבו כל ניחוש הופך לפרק בסדרה דרמטית.', 'בשוק ההון קוראים לזה "שוויון קרוב", ובשולחן הפוקר: "הכול על הקלף האחרון".', 'על גבול כזה, גם משחק של הדקות האחרונות יכול לשנות את המפה.'],
  qualified: ['מכאן והלאה אין טעויות מוקדמות, יש רק יציאות מהירות.', 'הנוקאאוט הוא כמו רמזור: מי שמהסס מחכה לשנה הבאה.', 'הנוקאאוט לא סולח, והוא גם לא שוכח מי טעה.'],
  stageDone: ['אין כמו נוקאאוט כדי להבין שכל נקודה היא קרוב משפחה.', 'בשלב הזה אפילו המזל צריך לעבוד בשביל הכסף.', 'בין הנופלים לבין העולים עומדים ניחוש או שניים, ואולי כוס קפה.'],
  champion: ['החוגגים מוזמנים להרים כוס, והמנוצחים להרים גבה.', 'זה הרגע שבו הגביע מקבל כתובת חדשה, לפחות עד התחרות הבאה.', 'אפשר להתחיל להכין נאום, ובעיקר להודות לניחושים שהסתדרו.'],
  pairLive: ['כל ניחוש הוא מטבע שנזרק באוויר, ושני הצדדים עוקבים אחריו.', 'זה קרב שכבר רושמים בספר ההיסטוריה, בלי עט ובלי דיו.', 'בקרב כזה אפילו נשימה לא נכונה יכולה לשנות את התוצאה.'],
});
Object.assign(C, {
  groupLeader: ['צריך לזכור שמי שמוביל באמצע המרוץ לא תמיד חוצה ראשון את הקו.', 'בשלב הבתים עוד אין ביטחון, יש רק קפה חזק ועצבים בריאים.', 'השאלה היא לא מי מוביל היום, אלא מי נושם לפני הסיום.'],
  bubble: ['מי שישן עכשיו ישן על הקו, אבל בלי כרית.', 'עוד כמה ניחושים, ושני הצדדים יחשבו אם לצחוק או לבכות.', 'זה הרגע לקחת נשימה עמוקה ולהזין את הניחושים בזמן.'],
  qualified: ['הפער בין גיבור למעידה הוא ניחוש אחד טוב או רע.', 'בפלייאוף הכול מתחיל מאפס, וגם מי שהיה ראשון בבית צריך להוכיח.', 'הדרך לגמר קצרה, אבל כל צעד בה הוא על חבל.'],
  stageDone: ['השלב הבא מתחיל מאפס, והניחושים הישנים נמחקים מהטבלה, אבל לא מהזיכרון של החברים.', 'מי שהעפיל מוזמן לנוח לרגע, ולא יותר.', 'כאן מתחילה האמת, או לפחות הצגה טובה.'],
  champion: ['מי שרוצה להתעמת, שיעשה זאת בתחרות הבאה.', 'הגמר נגמר, אבל הסיפורים ימשיכו להתגלגל בקבוצה עוד כמה ימים.', 'תודה לכל מי ששיחק, ובעיקר לכל מי ששמר על שפיות.'],
  pairLive: ['הדקות האחרונות יהיו שוות שתי כוסות קפה והרבה סבלנות.', 'מי שמצליח עכשיו לישון מוזמן ללמד קורס בשליטה.', 'ובינתיים הקהל במחאה שקטה: אנחנו רוצים עוד משחק אחד.'],
});
// the stars of the nights
Object.assign(T, {
  nightRecord: [
    (f) => `כוכב הלילה של השבוע: ${f.name}, ${f.pts} נקודות ב${f.dayName}${f.lead > 0 ? `, ויתרון של ${f.lead} על המקום השני` : ''}${f.reason ? `, בזכות ${f.reason}` : ''}.`,
    (f) => `לילה אחד, שם אחד: ${f.name} עם ${f.pts} נקודות ב${f.dayName}${f.lead > 0 ? `, ${f.lead} לפני הרודף הקרוב` : ''}${f.reason ? ` (${f.reason})` : ''}.`,
    (f) => `${f.pts} נקודות בלילה אחד של ${f.name} (${f.dayName})${f.lead > 0 ? `, ופער של ${f.lead} מהשני` : ''}${f.reason ? `: ${f.reason}` : ''}. בנאס"א היו מבקשים תעודת זהות.`,
  ],
  repeatStar: [
    (f) => `כוכב שחוזר: ${f.n} לילות השבוע ש${f.name} בראש (${f.dayNames}). זה כבר לא מקרה, זה הרגל.`,
    (f) => `${f.name}: ${f.n} כוכבי לילה בשבוע אחד (${f.dayNames}). בשמיים קוראים לזה מערכת כוכבים, בטבלה קוראים לזה משמרת קבועה.`,
    (f) => `${f.n} פעמים השבוע התואר הלילי הלך אל ${f.name} (${f.dayNames}). פעם שנייה היא מקרה, פעם שלישית היא מסורת.`,
  ],
  starSpecial: [
    (f) => `כוכב ${f.dayName}: ${f.name} עם ${f.pts} נקודות, בזכות ${f.reason}.`,
    (f) => `מאחורי ${f.pts} הנקודות של ${f.name} ב${f.dayName} עומדת ${f.reason}. כוכבים לא נולדים סתם, לפעמים הם נולדים מניחוש.`,
    (f) => `${f.dayName}: ${f.name} כוכב הלילה, ${f.pts} נקודות. הסוד: ${f.reason}.`,
  ],
});
Object.assign(E, {
  nightRecord: ['זה סוג הלילה שבו הטלוויזיה מבקשת הפסקת פרסומות כדי להתאושש.', 'במחשבון של הטבלה כבר שמעו מישהו אומר "וואו" בקול.', 'ככה נראה לילה שבו כל פיסת מזל יושבת במקום הנכון.'],
  repeatStar: ['אצל המתחרים כבר מחפשים שעון מעורר כדי לעקוב.', 'היסטוריונים של ניחושים קוראים לזה שושלת, גם אם היא באורך שבוע.', 'בשמיים הכוכבים מתחלפים, ופה הם נשארים בעמדה כמו שומרי ראש.'],
  starSpecial: ['הקהל בבית מחא כפיים, והקהל באולפן ביקש עוד כוס מים.', 'זה בדיוק ההבדל בין לצפות מהיציע לבין לשחק במגרש.', 'בבורסה זה נקרא תזמון מושלם, בכדורסל: שליפה מהמותן.'],
});
Object.assign(C, {
  nightRecord: ['השאר חזרו הביתה עם עיפרון ביד ומחשבות בראש.', 'אם היו מחלקים מדליות על ניחושים, הערב הזה היה מזכה בשני סטים.', 'לילות כאלה נשארים בזיכרון הקבוצתי עד העונה הבאה.'],
  repeatStar: ['מי שלא מצליח לעקוף מוזמן להצטרף.', 'הלילה הבא יגלה אם זה שגרה או הפסקה.', 'ובינתיים הקהל מצביע ברגליים, ועם הרבה סקרנות.'],
  starSpecial: ['הסיפור הזה ממשיך לעניין את מי שבחר אחרת.', 'מי שנתן עדיפות לביטחון קיבל שיעור בהימור.', 'בפעם הבאה, גם המסורתיים יסתכלו בעיניים אחרות על הטבלה.'],
});

// the top of the table
Object.assign(T, {
  top3: [
    (f) => `שלושת הראשונים בטבלה: ${f.list}. ${f.moveText}`.trim(),
    (f) => `הפודיום כרגע: ${f.list}. ${f.moveText}`.trim(),
    (f) => `בצמרת הטבלה: ${f.list}. ${f.moveText}`.trim(),
  ],
});
Object.assign(E, {
  top3: ['בגובה כזה כבר מרגישים את האוויר הדליל.', 'מי שיושב שם יודע שכל ניחוש הוא צעד על קרח דק.', 'הפודיום קטן, והרצון להיכנס אליו גדול.'],
});
Object.assign(C, {
  top3: ['הרודפים כבר מדפיסים כרטיסי עלייה.', 'עד שבוע הבא כל מקום הוא רק השאלה.', 'מי שמסתכל מלמטה מוזמן לנסות לקצר את הסולם.'],
});

// records of the season
Object.assign(T, {
  dayRecord: [
    (f) => `שיא יומי חדש בעונה: ${f.name} עם ${f.pts} נקודות ב${f.dayName}, מעל השיא הקודם של ${f.prevName} (${f.prevPts}).`,
    (f) => `הספרים נפתחו מחדש: ${f.pts} נקודות בלילה אחד של ${f.name} (${f.dayName}) שוברות את השיא של ${f.prevName}, ${f.prevPts}.`,
    (f) => `${f.name} כתב היסטוריה ב${f.dayName}: ${f.pts} נקודות בלילה אחד, ו${f.prevName} (${f.prevPts}) יורד מהפודיום של השיא.`,
  ],
  weekHigh: [
    (f) => `שיא שבועי חדש: ${f.name} אסף ${f.pts} נקודות בשבוע אחד, מול השיא הקודם של ${f.prevName} (${f.prevPts}).`,
    (f) => `${f.pts} נקודות בשבוע אחד של ${f.name}, יותר מכל שבוע קודם בעונה (השיא הקודם: ${f.prevPts} אצל ${f.prevName}).`,
    (f) => `מצביעים על שבוע אחד בלוח: ${f.name}, ${f.pts} נקודות, ושיא העונה עובר מ${f.prevName} (${f.prevPts}).`,
  ],
  weekLow: [
    (f) => `שיא שלילי שבועי: ${f.name} עם ${f.pts} נקודות בשבוע אחד, פחות מהשפל הקודם של ${f.prevName} (${f.prevPts}).`,
    (f) => `השבוע הנמוך ביותר בעונה: ${f.name}, ${f.pts} נקודות. השפל הקודם היה ${f.prevPts} אצל ${f.prevName}.`,
    (f) => `${f.pts} נקודות בלבד בשבוע שלם אצל ${f.name}, שבירת השפל של ${f.prevName} (${f.prevPts}). גם זה שיא, אם כי לא מהסוג שתולים על הקיר.`,
  ],
  weekStarRepeat: [
    (f) => `כוכב השבוע בפעם ה-${f.n}: ${f.name}${f.consecutive ? ', ברצף' : ''}, עם ${f.pts} נקודות.`,
    (f) => `${f.name} שוב בראש השבוע (${f.pts} נקודות): זה כבר כוכב השבוע ה-${f.n}${f.consecutive ? ' ברצף' : ''}.`,
    (f) => `התואר חוזר אל ${f.name}: כוכב השבוע בפעם ה-${f.n}${f.consecutive ? ', ובלי להפסיק' : ''}, ${f.pts} נקודות.`,
  ],
});
Object.assign(E, {
  dayRecord: ['שיאים נועדו להישבר, אבל לא תמיד בהפרש כזה.', 'המחשבון ביקש הפסקה והמעריצים ביקשו עוד.', 'בספר השיאים כבר מחפשים עט חדש.'],
  weekHigh: ['שבוע כזה לא נשכח בקלות, גם לא על ידי מי שנשארו מאחור.', 'בבורסה זה היה נקרא פריצת שיא, ובכדורסל: שבוע של פלייאוף.', 'מי שרצה להתחרות בשבוע הזה, כנראה הביא קלמר.'],
  weekLow: ['נחמה: אין לאן לרדת, חוץ מלעלות.', 'הדרך חזרה מתחילה בניחוש אחד טוב, והוא כבר בדרך.', 'כולם מכירים שבוע כזה, אבל רק אחד קיבל עליו תעודה.'],
  weekStarRepeat: ['מי שחושב שזה מקרה מוזמן לנסות להפיל את זה.', 'התארים האלה לא מתחלקים, הם נאספים.', 'זה כבר לא כוכב, זו קבוצת כוכבים עם כתובת קבועה.'],
});
Object.assign(C, {
  dayRecord: ['היום שאחרי כבר מתחיל עם אתגר חדש לכולם.', 'מי שרוצה את השיא חזרה יודע איפה למצוא אותו.', 'נשאר רק לראות מי יעז להתקרב.'],
  weekHigh: ['השבוע הבא יגלה אם זה שיא או קיצור דרך.', 'מי שמבקש לשבור אותו, שיתחיל לאסוף ניחושים כבר עכשיו.', 'ובינתיים הטבלה שומרת את המספר על הקיר.'],
  weekLow: ['השבוע הבא הוא הזדמנות להתחיל מחדש.', 'מי שנפל ידע לקום, ובלי להודיע לכולם.', 'עכשיו הכול רק יכול להשתפר.'],
  weekStarRepeat: ['הרודפים כבר מתחילים לתכנן את ההתקפה.', 'נראה מי יעצור את המומנטום.', 'השבוע הבא יוכיח אם זו שושלת או רק פרק יפה.'],
});
Object.assign(T, {
  cupEliminated: [
    (f) => `${cn(f.comp)}: שלב הבתים נגמר, ו-${f.stay} עולים לשמינית הגמר. הודחו ${f.out}: ${f.names}. תודה על ההשתתפות, והזמנה חמה לצפות מהיציע עם פופקורן.`,
    (f) => `נסגר שלב הבתים ב${cn(f.comp)}: ${f.out} הודחו (${f.names}), ו-${f.stay} ממשיכים. בשלב הבא אין מקום לקפה קר.`,
    (f) => `בבתים של ${cn(f.comp)} ירד המסך על ${f.names}. ${f.stay} האחרים עוברים לשמינית הגמר, ושם הכול מתחיל מאפס.`,
  ],
});
Object.assign(E, {
  cupEliminated: ['מי שהודח יכול להתנחם בכך שהטבלה הכללית עדיין פתוחה בפניהם.', 'ההדחה בשלב הבתים כואבת, אבל היא לא סוף העולם, רק סוף הבית.', 'המשחק נמשך גם בלעדיהם, ויש להניח שהם ימשיכו לנחש מהספה.'],
});
Object.assign(C, {
  cupEliminated: ['בשמינית הגמר אין הרבה זמן לנשום, אבל יש הרבה נקודות ללכוד.', 'מי שעלה מוזמן לאפס את הזיכרון, כי הטבלה עושה זאת בכל מקרה.', 'ועכשיו נראה מי ישרוד את ארבעת הבתים החדשים.'],
});
const QUIET = 'שבוע שקט בטבלה: כל המשתתפים התקדמו בקצב של תור בסניף הדואר. נחכה לשבוע הבא, שבטח יהיה סוער יותר.';

// a deterministic "random" choice: the same seed always gives the same text, and a new seed gives a new mix (not a short cycle)
function rnd(seed, salt) {
  let x = (Math.imul(seed + 1, 2654435761) ^ Math.imul(salt + 7, 40503)) >>> 0;
  x = Math.imul(x ^ (x >>> 15), 2246822519) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 3266489917) >>> 0;
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}
const pick = (list, seed, salt) => list[Math.floor(rnd(seed, salt) * list.length)];

/** n texts into paragraphs: up to 4 = a paragraph each; more = 4 paragraphs (5 when there are more than 12 facts), shared as evenly as possible (the strongest ones get the extra facts). */
function toParagraphs(parts) {
  if (parts.length <= 4) return parts;
  const groups = parts.length > 12 ? 5 : 4;
  const base = Math.floor(parts.length / groups);
  const extra = parts.length % groups;
  const out = [];
  let i = 0;
  for (let p = 0; p < groups; p += 1) { const size = base + (p < extra ? 1 : 0); out.push(parts.slice(i, i + size).join(' ')); i += size; }
  return out;
}

/**
 * The summary: a text for every fact (the fact + a second sentence + a closing line), up to 10 facts in 3-4 paragraphs (fewer paragraphs when the week was quiet),
 * at most 300 words in all (the weakest fact is dropped if it is longer). seed picks the variants: a different seed = another version of the same facts.
 */
export function writeSummary(facts, { seed = 0, monthName = (k) => k } = {}) {
  let used = selectFacts(facts);
  if (used.length === 0) return { paragraphs: [QUIET], words: wordCount(QUIET), facts: [] };
  const sd = Math.abs(Math.trunc(seed));
  const compact = used.length > 8; // many facts: the fact + ONE closing line (a joke or an outlook), so that the text stays readable
  const parts = used.map((f, i) => {
    const t = pick(T[f.type], sd, i * 3)({ ...f, monthName: f.month ? monthName(f.month) : '' });
    const e = pick(E[f.type], sd, i * 3 + 1);
    const c = pick(C[f.type], sd, i * 3 + 2);
    return compact ? `${t} ${(sd + i) % 2 ? e : c}` : `${t} ${e} ${c}`;
  });
  let paragraphs = toParagraphs(parts);
  let texts = parts;
  while (used.length > 1 && wordCount(paragraphs.join(' ')) > MAX_WORDS) { // drop the weakest fact that is not a star / record
    let i = used.length - 1;
    while (i > 0 && used[i].must) i -= 1;
    if (used[i].must) break;
    used = used.filter((_, k) => k !== i); texts = texts.filter((_, k) => k !== i); paragraphs = toParagraphs(texts);
  }
  return { paragraphs, words: wordCount(paragraphs.join(' ')), facts: used };
}

/** A line per fact, for the admin to check and for the prompt. No verb is about a person (the app does not know who is a he or a she). */
export function factLine(f) {
  switch (f.type) {
    case 'climber': return `${f.name}: עלייה של ${f.delta} מקומות בטבלה (מהמקום ${f.from} ל-${f.to})`;
    case 'faller': return `${f.name}: ירידה של ${f.drop} מקומות בטבלה (מהמקום ${f.from} ל-${f.to})`;
    case 'leaderChange': return `ראש הטבלה עבר ${pre('מ', f.prev)} ${pre('ל', f.name)}`;
    case 'monthLeader': return `אלוף החודש (${f.month}): ${f.name} בראש הטבלה החודשית, במקום ${f.prev}`;
    case 'mvp': return `הכי הרבה נקודות השבוע: ${f.name} (${f.pts})`;
    case 'ghost': return `הכי מעט נקודות השבוע (מבין מי שניחשו): ${f.name} (${f.pts})`;
    case 'hotStreak': return `רצף של ${f.n} מנצחים נכונים: ${f.name}`;
    case 'coldStreak': return `רצף של ${f.n} החטאות מנצח: ${f.name}`;
    case 'hardGame': return `משחק קשה, ${f.game}: רק ${f.k} מתוך ${f.n} ניחשו את המנצח. בין הפוגעים: ${f.name}, עם ${f.kindNoun}`;
    case 'jokerFail': return `הג׳וקר של ${f.name} על ${f.game}: 0 נקודות`;
    case 'jokerWin': return `הג׳וקר של ${f.name} על ${f.game}: ${f.pts} נקודות`;
    case 'exactKing': return `${f.n} תוצאות מדויקות השבוע: ${f.name}`;
    case 'loneWolf': return `${f.n} תוצאות ייחודיות (רק אחד ניחש כך) השבוע: ${f.name}`;
    case 'groupLeader': return `${f.comp}, בית ${f.group}: ראש הטבלה עבר ${pre('מ', f.prev)} ${pre('ל', f.name)}`;
    case 'bubble': return `${f.comp}, בית ${f.group}: ${f.gap} נקודות בין ${f.name2} (המקום האחרון שעולה) לבין ${f.name3}`;
    case 'qualified': return `${f.comp}: ${f.done || 'שלב הבתים'} הסתיים. העולים: ${f.names}`;
    case 'cupEliminated': return `${f.comp}: שלב הבתים הסתיים. ${f.out} הודחו: ${f.names}. ${f.stay} ממשיכים לשמינית הגמר`;
    case 'stageDone': return `${f.comp}: ${f.stage} הסתיים. המעפילים: ${f.winners}. הצמוד ביותר: ${f.closest.winner} על ${f.closest.loser}, ${f.closest.margin} נקודות`;
    case 'champion': return `${f.comp}: האלוף ${f.name}, מול ${f.runner}, בהפרש ${f.margin} נקודות`;
    case 'pairLive': return `${f.comp}, ${f.stage}: ${f.a} מול ${f.b}, פער של ${f.margin} נקודות`;
    case 'nightRecord': return `הניקוד הלילי הגבוה ביותר של השבוע: ${f.name}, ${f.pts} נקודות ב${f.dayName}, ${f.lead} נקודות לפני השני${f.reason ? ` (${f.reason})` : ''}`;
    case 'repeatStar': return `כוכב הלילה ${f.n} פעמים השבוע: ${f.name} (${f.dayNames})`;
    case 'top3': return `שלושת הראשונים בטבלה: ${f.list}. ${f.moveText}`;
    case 'dayRecord': return `שיא חדש בעונה לנקודות בלילה אחד: ${f.name}, ${f.pts} נקודות ב${f.dayName} (השיא הקודם: ${f.prevPts}, ${f.prevName})`;
    case 'weekHigh': return `שיא שבועי חדש בעונה: ${f.name}, ${f.pts} נקודות (השיא הקודם: ${f.prevPts}, ${f.prevName})`;
    case 'weekLow': return `שיא שבועי נמוך חדש בעונה: ${f.name}, ${f.pts} נקודות (הנמוך הקודם: ${f.prevPts}, ${f.prevName})`;
    case 'weekStarRepeat': return `כוכב השבוע בפעם ה-${f.n}${f.consecutive ? ' ברצף' : ''}: ${f.name} (${f.pts} נקודות)`;
    case 'starSpecial': return `כוכב ${f.dayName}: ${f.name} (${f.pts} נקודות), בזכות ${f.reason}`;
    default: return JSON.stringify(f);
  }
}

/** A ready prompt for Claude (or any chat assistant): the same facts, for a fresher text. */
export function claudePrompt(facts) {
  const lines = (facts.length ? facts : []).map((f) => `- ${factLine(f)}`).join('\n') || '- שבוע שקט, לא קרה משהו חריג';
  return `כתוב סיכום שבועי הומוריסטי בעברית לקבוצת חברים שמשחקים משחק ניחושי NBA.
דרישות: עד ${MAX_WORDS} מילים, 4 עד 5 פסקאות (פחות אם אין הרבה מה לספר). הומור חד ואוהב, עם מושגים ודימויים מעולמות שונים (ספורט, בורסה, טיפוס הרים, חלל, קולנוע, מטבח וכו') על המשתתפים ועל מה שקרה השבוע. ניסוח ניטרלי מבחינה מגדרית (אנחנו לא יודעים מי גבר ומי אישה), בלי העלבות, ובלי להמציא עובדות מעבר לרשימה.
העובדות של השבוע:
${lines}`;
}
