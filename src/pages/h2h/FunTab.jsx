import { useState } from 'react';
import { useLang } from '../../contexts/LangContext.jsx';
import VsRow from '../../components/VsRow.jsx';
import { useFunPairs, usePlayerStats } from '../../hooks/useH2H.js';

/**
 * "Pairs for fun": the admin picks two players (optionally a day window); the page shows their game points, with the joker's doubling.
 * A switch shows the score WITHOUT the bonus-question points (the default) or WITH them (= the main-table total). A pair whose window cuts days (the bonus belongs to no day) is shown the same in both views; a window from the first day of the season counts as the whole season.
 */
export default function FunTab() {
  const { t } = useLang();
  const pairs = useFunPairs();
  const { nameOf, funResult } = usePlayerStats();
  const [withBonus, setWithBonus] = useState(false);
  if (pairs === undefined) return <p className="muted">{t('common.loading')}</p>;
  if (pairs.length === 0) return <p className="muted">{t('h2h.noPairs')}</p>;
  return (
    <div>
      <h3 className="bq-title">{t('h2h.funTitle')}</h3>
      <div className="tabs" role="group" aria-label={t('h2h.fun.view')}>
        <button type="button" className={`tab${!withBonus ? ' active' : ''}`} aria-pressed={!withBonus} onClick={() => setWithBonus(false)}>{t('h2h.fun.noBonus')}</button>
        <button type="button" className={`tab${withBonus ? ' active' : ''}`} aria-pressed={withBonus} onClick={() => setWithBonus(true)}>{t('h2h.fun.withBonus')}</button>
      </div>
      <p className="muted small">{t(withBonus ? 'h2h.fun.withBonusNote' : 'h2h.fun.noBonusNote')}</p>
      {pairs.map((p) => {
        const { a, b, winner: win, bonusApplied } = funResult(p, { bonus: withBonus }); // game points WITH the joker's doubling (the other H2H competitions do not count the joker)
        const windowNote = p.from || p.to ? `${p.from || '…'} → ${p.to || '…'}` : '';
        const note = [p.label, windowNote, withBonus && !bonusApplied ? t('h2h.fun.windowNoBonus') : ''].filter(Boolean).join(' · ');
        return <VsRow key={p.id} nameA={nameOf(p.user1)} scoreA={a} nameB={nameOf(p.user2)} scoreB={b} winner={win} note={note} />;
      })}
    </div>
  );
}
