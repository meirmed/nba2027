import { useEffect, useMemo, useState } from 'react';
import { collection, doc, getDoc, getDocs } from 'firebase/firestore';
import { db } from '../../firebase.js';
import { useLang } from '../../contexts/LangContext.jsx';
import { useSettings, useScoring } from '../../contexts/SettingsContext.jsx';
import { useTeams } from '../../contexts/TeamsContext.jsx';
import { usePoints } from '../../contexts/PointsContext.jsx';
import { useGames } from '../../hooks/useGames.js';
import { useMidTournament } from '../../hooks/useMidTournament.js';
import { useH2HCupDoc } from '../../hooks/useH2HCup.js';
import { countsForStandings } from '@shared/games.js';
import { MAX_WORDS, claudePrompt, computeFacts, factLine, ledgerFromDetail, nightKeyOfMs, streaksFromDetail, windowOptions, wordCount, writeSummary } from '@shared/weeklySummary.js';
import { dayKey, formatDateTime } from '../../utils/dates.js';

/** Admin -> "Weekly summary": the interesting things of a week, found in the data, and a short funny text about them (up to 520 words) to copy to the group. */
export default function AdminWeeklySummaryPanel() {
  const { t, lang } = useLang();
  const settings = useSettings();
  const scoring = useScoring();
  const { teams } = useTeams();
  const { baseRows } = usePoints();
  const { games } = useGames();
  const { data: mid } = useMidTournament(); // the mid-season tournament and Head to Head: their facts appear once they are set up
  const { data: h2h } = useH2HCupDoc(); // the Head to Head competition (h2hTournament/cup)
  const tz = settings.timezone;

  const [nowMs] = useState(() => Date.now()); // the summary covers everything up to the moment it was asked for
  const weeks = useMemo(() => windowOptions(nowMs), [nowMs]); // [from last Saturday 20:00 until now, the periods before it]
  const [pick, setPick] = useState(null); // the chosen period (null = automatic: the current one when it already has finished games, otherwise the one that has just ended)
  const [detail, setDetail] = useState(undefined); // pointsDetail of everybody (points of every finished game): the table at any moment, records. undefined = loading, null = could not be read
  const [seed, setSeed] = useState(0); // another version of the same facts
  const [picks, setPicks] = useState({}); // {gameId: {uid: pick} | null (not published)}
  const [loading, setLoading] = useState(false);
  const [text, setText] = useState('');
  const [edited, setEdited] = useState(false);
  const [copied, setCopied] = useState('');
  const finishedIn = (x) => games.filter((g) => countsForStandings(g, settings.countedRounds) && g.status === 'finished' && g.tipoff && g.tipoff.toMillis() >= x.loMs && g.tipoff.toMillis() < x.hiMs);
  const idx = pick ?? (finishedIn(weeks[0]).length > 0 ? 0 : 1);
  const w = weeks[idx];
  const wLo = dayKey(new Date(w.loMs), tz); // the days of the period (for the tournaments and the month)
  const wHi = dayKey(new Date(w.hiMs - 1), tz);

  useEffect(() => { // one read when the tab opens (these numbers change only when a game ends)
    let alive = true;
    getDocs(collection(db, 'pointsDetail')).then((s) => { if (alive) setDetail(Object.fromEntries(s.docs.map((d) => [d.id, d.data().byGame || {}]))); }).catch(() => { if (alive) setDetail(null); });
    return () => { alive = false; };
  }, []);
  const { ledger, streaks } = useMemo(() => {
    if (!detail) return { ledger: null, streaks: null }; // without it the table is built from the daily points and the streaks only from the period
    const ms = Object.fromEntries(games.filter((g) => g.tipoff).map((g) => [g.id, g.tipoff.toMillis()]));
    return { ledger: ledgerFromDetail(detail, ms), streaks: streaksFromDetail(detail, ms) };
  }, [detail, games]);

  const weekGames = useMemo(() => finishedIn(w), [games, settings.countedRounds, w]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { // the published picks of the week's games (one read per game, kept while the tab is open)
    const missing = weekGames.filter((g) => picks[g.id] === undefined);
    if (missing.length === 0) return undefined;
    let alive = true;
    setLoading(true);
    Promise.all(missing.map(async (g) => {
      try { const s = await getDoc(doc(db, 'picks', g.id)); return [g.id, s.exists() ? (s.data().picks || {}) : null]; } catch { return [g.id, null]; }
    })).then((entries) => { if (alive) { setPicks((p) => ({ ...p, ...Object.fromEntries(entries) })); setLoading(false); } });
    return () => { alive = false; };
  }, [weekGames]); // eslint-disable-line react-hooks/exhaustive-deps

  const bracketGames = useMemo(() => games.filter((g) => g.tipoff && countsForStandings(g, settings.countedRounds)).map((g) => ({ dayKey: dayKey(g.tipoff, tz), status: g.status })), [games, settings.countedRounds, tz]);
  const unfinishedDays = useMemo(() => [...new Set(games.filter((g) => g.tipoff && countsForStandings(g, settings.countedRounds) && (g.status === 'scheduled' || g.status === 'live')
    && g.tipoff.toMillis() >= w.loMs && g.tipoff.toMillis() < w.hiMs).map((g) => nightKeyOfMs(g.tipoff.toMillis())))], [games, settings.countedRounds, w]); // the nights that still have a game: no star for them
  const teamName = (abbr) => teams[abbr]?.[lang === 'he' ? 'shortHe' : 'shortEn'] || abbr;
  const monthName = (key) => new Intl.DateTimeFormat(lang === 'he' ? 'he-IL' : 'en-GB', { month: 'long', timeZone: 'UTC' }).format(new Date(`${key}-15T12:00:00Z`));
  const busy = loading || detail === undefined;
  const facts = useMemo(() => (busy ? [] : computeFacts({
    rows: baseRows, scoring, weekLo: wLo, weekHi: wHi, loMs: w.loMs, hiMs: w.hiMs, ledger, streaks, picksByGame: picks, teamName, mid: mid ?? null, h2h: h2h ?? null, bracketGames, unfinishedDays,
    games: weekGames.map((g) => ({ id: g.id, round: g.round, status: g.status, t1: g.t1, t2: g.t2, s1: g.s1, s2: g.s2, tipoffMs: g.tipoff.toMillis() })),
  })), [busy, baseRows, scoring, w, picks, weekGames, teams, lang, mid, h2h, bracketGames, unfinishedDays, ledger, streaks]); // eslint-disable-line react-hooks/exhaustive-deps
  const summary = useMemo(() => writeSummary(facts, { seed, monthName }), [facts, seed, lang]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (!edited) setText(summary.paragraphs.join('\n\n')); }, [summary, edited]);

  const copy = async (what, value) => {
    try { await navigator.clipboard.writeText(value); setCopied(what); setTimeout(() => setCopied(''), 2000); } catch { setCopied(''); }
  };
  const words = wordCount(text);
  const label = (x) => `${formatDateTime(x.loMs, lang, tz)} – ${x.current ? t('ws.sofar') : formatDateTime(x.hiMs, lang, tz)}`;

  return (
    <div className="card">
      <h3 className="bq-title">{t('ws.title')}</h3>
      <p className="muted small">{t('ws.intro')}</p>

      <div className="row-gap">
        <label className="muted small" htmlFor="ws-week">{t('ws.week')}</label>
        <select id="ws-week" className="input" value={idx} onChange={(e) => { setPick(Number(e.target.value)); setSeed(0); setEdited(false); }}>
          {weeks.map((x, i) => <option key={x.loMs} value={i}>{label(x)}</option>)}
        </select>
      </div>

      {busy ? <p className="muted">{t('common.loading')}</p> : (
        <>
          <textarea className="input ws-text" dir="auto" rows={15} value={text} onChange={(e) => { setText(e.target.value); setEdited(true); }} />
          <div className={`small ${words > MAX_WORDS ? 'error' : 'muted'}`}>{t('ws.words', { n: words, max: MAX_WORDS })}</div>
          <div className="everyone-actions">
            <button className="btn" onClick={() => copy('text', text)}>{copied === 'text' ? `✓ ${t('ws.copied')}` : t('ws.copy')}</button>
            <button className="btn ghost" onClick={() => { setSeed((s) => s + 1); setEdited(false); }}>{t('ws.another')}</button>
            <button className="btn ghost" onClick={() => copy('prompt', claudePrompt(summary.facts.length ? summary.facts : facts.slice(0, 6)))}>{copied === 'prompt' ? `✓ ${t('ws.copied')}` : t('ws.prompt')}</button>
          </div>
          <p className="muted small">{t('ws.promptHint')}</p>

          <details>
            <summary>{t('ws.facts', { n: facts.length })}</summary>
            {facts.length === 0 ? <p className="muted small">{t('ws.noFacts')}</p> : <ul className="small">{facts.map((f, i) => <li key={i} dir="auto">{factLine(f)}</li>)}</ul>}
            <p className="muted small">{weekGames.length} {t('ws.gamesInWeek')}</p>
          </details>
        </>
      )}
    </div>
  );
}
