import { createPortal } from 'react-dom';
import { useEffect } from 'react';
import { gisTier, pgisLabel, posColor, computeCategoryGIS, computePGIS } from '../lib/gis.js';

// Right-side inspection panel. Replaces the old centered modal — the
// player's full breakdown (category contributions, raw stat line,
// leverage notes) lives here while the slim card on the page just
// surfaces GIS / GIS+ / pGIS + pill stats.
//
// Behavior: fixed-position overlay anchored to the right edge of the
// viewport, below the sticky 56px header. No backdrop — clicking
// elsewhere on the report (including another player card) doesn't
// close it; instead, swapping cards updates `p`. Close via the X
// button or pressing Escape.
// Aggregate per-set counters for one (player, school) across a set of
// sets of a match. `selectedSets` is 1-indexed; when empty/null, the
// aggregate covers every set in the game. Returns the summed counter
// array for the named category key ('srv', 'rcv', 'atk', 'set', 'hos')
// or null when the quality file isn't loaded yet or the player has no
// touches in that category for the selected scope. `arrLen` is the
// expected length of that category's counter array; see
// build_pbp_quality_by_match.py.
function aggregateAcrossSets(pbpQualityForGame, playerKey, catKey, arrLen, selectedSets) {
  if (!pbpQualityForGame || !playerKey) return null;
  const agg = new Array(arrLen).fill(0);
  let found = false;
  const keys = (selectedSets && selectedSets.length)
    ? selectedSets.map(String)
    : Object.keys(pbpQualityForGame);
  for (const setNum of keys) {
    const entry = pbpQualityForGame[setNum]?.[playerKey];
    const arr = entry?.[catKey];
    if (!arr) continue;
    found = true;
    for (let i = 0; i < arrLen; i++) agg[i] += (arr[i] || 0);
  }
  return found ? agg : null;
}

export default function PlayerInspector({ p, onClose, nSets, categoryPgisTables, pbpQualityForGame, selectedSets }) {
  // Wire ESC → close so the panel feels keyboard-native.
  useEffect(() => {
    function onKey(e) { if (e.key === 'Escape') onClose(); }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Categories come back from computeCategoryGIS as per-SET rates (vol = raw / ns).
  // The displayed headline p.gis / p.gisPlus is per-MATCH (Python overlay value).
  // Rescale each category proportionally so its row sums to the headline,
  // preserving relative shape while keeping the math additive in the
  // user's eyes. p.pGIS is per-position percentile and unaffected.
  // c.gisNeutral is left at per-set so the per-category pGIS lookup
  // against `categoryPgisTables` (built on per-set baselines) stays valid.
  // Per-category "did the player participate" activity check. Fixes the
  // case where a player served (or received, etc.) but produced a neutral
  // outcome — e.g. a setter with 8 serves, 0 aces, 0 errors would net
  // out to 0 GIS on the serving line and get filtered out entirely.
  // Preferred over `c.gis > 0` alone so the display reflects actual
  // participation, not just scoring outcomes.
  const CATEGORY_ACTIVITY_KEYS = {
    attack:    ['total_attacks'],
    blocking:  ['block_solos', 'block_assists', 'blocking_errors'],
    defense:   ['digs'],
    receiving: ['reception_attempts'],
    serving:   ['serve_attempts'],
    setting:   ['assists', 'set_errors', 'set_attempts', 'ball_handling_errors'],
  };
  const hadActivity = (c) => {
    const keys = CATEGORY_ACTIVITY_KEYS[c.key] || [];
    return keys.some(k => (p[k] || 0) > 0);
  };
  const rawCats   = computeCategoryGIS(p, p.ns, p.avgLev, p.oppMod)
                      .filter(c => c.gis > 0 || hadActivity(c));
  const sumGis     = rawCats.reduce((s, c) => s + c.gis,     0) || 1;
  const sumGisPlus = rawCats.reduce((s, c) => s + c.gisPlus, 0) || 1;
  const gScale     = (p.gis     || 0) / sumGis;
  const gpScale    = (p.gisPlus || 0) / sumGisPlus;
  const cats = rawCats.map(c => ({
    ...c,
    gis:     c.gis     * gScale,
    gisPlus: c.gisPlus * gpScale,
    pGIS: categoryPgisTables
      ? computePGIS(c.gisNeutral, p.position, nSets, categoryPgisTables[c.key])
      : null,
  }));
  // (maxGis used to drive the per-category bar, but it made each bar a
   // relative-contribution signal that fought the pGIS number right next
   // to it. Bars now reflect pGIS directly — 0-10 — so bar and number
   // tell the same story.)

  const [, tc]         = gisTier(p.gis);
  const pc             = posColor(p.position);
  const [pLabel, pCls] = pgisLabel(p.pGIS);

  return createPortal(
    <aside className="inspector-panel" role="complementary" aria-label="Player detail">
      {/* Header: position badge + name + team + close */}
      <div className="inspector-hdr" style={{ borderLeft: `3px solid ${pc}` }}>
        <div className="inspector-hdr-left">
          <span className="pos-badge" style={{ background: `${pc}20`, color: pc, borderColor: `${pc}40` }}>
            {p.position}
          </span>
          <div className="inspector-name-block">
            <div className="inspector-name">{p.name}</div>
            <div className="inspector-team">{p.team}</div>
          </div>
        </div>
        <button className="inspector-close" onClick={onClose} aria-label="Close inspector">✕</button>
      </div>

      {/* Overall scores */}
      <div className="inspector-scores">
        <div className="modal-score-block">
          <span className="modal-score-num" style={{ color: tc }}>{p.gis.toFixed(2)}</span>
          <span className="score-lbl">GIS</span>
        </div>
        <div className="score-divider" />
        <div className="modal-score-block">
          <span className="modal-score-num" style={{ color: 'var(--gisplus)' }}>{p.gisPlus.toFixed(2)}</span>
          <span className="score-lbl">GIS+</span>
        </div>
        <div className="score-divider" />
        <div className="modal-score-block">
          <span className={`pgis-ctx ${pCls}`} style={{ marginBottom: '0.2rem' }}>{pLabel}</span>
          <span className="modal-score-num">{p.pGIS !== null ? p.pGIS.toFixed(2) : '—'}</span>
          <span className="score-lbl">pGIS</span>
        </div>
      </div>
      <div style={{ fontFamily: "'JetBrains Mono',monospace", fontSize: '0.58rem', color: 'var(--muted)', marginTop: '-0.4rem', letterSpacing: '0.04em' }}>
        Per-match values · category contributions sum to GIS.
      </div>

      {/* Category breakdown */}
      <div className="modal-section-lbl">BREAKDOWN BY CATEGORY</div>
      <div className="modal-cats">
        {cats.map(c => (
          <div key={c.key} className="modal-cat-row">
            <span className="modal-cat-label">{c.label}</span>
            <div className="modal-cat-bar-wrap">
              <div className="modal-cat-bar-track">
                <div
                  className="modal-cat-bar-fill"
                  style={{ width: `${c.pGIS != null ? Math.min(Math.max((c.pGIS / 10) * 100, 0), 100).toFixed(1) : '0'}%` }}
                />
              </div>
            </div>
            <span className="modal-cat-gis" style={{ color: tc }}>{c.gis.toFixed(2)}</span>
            <span className="modal-cat-gisplus">{c.gisPlus.toFixed(2)}</span>
            <span className="modal-cat-pgis">{c.pGIS !== null ? c.pGIS.toFixed(1) : '—'}</span>
            <span className="modal-cat-hdrs">GIS / GIS+ / pGIS</span>
          </div>
        ))}
        {cats.length === 0 && (
          <div style={{ color: 'var(--muted)', fontFamily: "'JetBrains Mono',monospace", fontSize: '0.7rem' }}>
            No contributing stats
          </div>
        )}
      </div>

      {/* Efficiency row */}
      {(() => {
        const ta    = p.total_attacks      || 0;
        const sva   = p.serve_attempts     || 0;
        const rca   = p.reception_attempts || 0;
        const sta   = p.set_attempts       || 0;
        const bs    = p.block_solos        || 0;
        const ba    = p.block_assists      || 0;
        const be    = p.blocking_errors    || 0;
        const ns    = p.ns                 || 0;
        const hasBlk = (bs + ba + be) > 0;
        if (ta + sva + rca + sta === 0 && !hasBlk) return null;
        const recPct = rca > 0 ? (rca - (p.reception_errors || 0)) / rca : 0;
        // BLK+: (solos + 0.5 × assists − errors) / sets. Same formula as
        // the Seasons tool's BLK+ column. No qualification threshold at
        // the per-match scale — one game is always a small sample.
        const blkPlus = ns > 0 ? (bs + 0.5 * ba - be) / ns : 0;
        // Per-game stats derived from the PBP quality file. All fall
        // back to "—" while the file is loading, or if no touch record
        // was found for that category.
        const playerKey = p.name && p.team
          ? `${p.name.toLowerCase().trim()}|${p.team.toLowerCase().trim()}`
          : null;
        // SRV+ per-game: (ace + great) / total, scoped to any active
        // set-level filter (whole match when none).
        const srvAgg = aggregateAcrossSets(pbpQualityForGame, playerKey, 'srv', 6, selectedSets);
        const srvPlus = (srvAgg && srvAgg[0] > 0)
          ? (srvAgg[1] + srvAgg[2]) / srvAgg[0] : 0;
        const srvPlusActive = !!(srvAgg && srvAgg[0] > 0);
        // SET HIT%: hitting % off this setter's sets.
        // hos counter is [attempts, kills, errors].
        const hosAgg = aggregateAcrossSets(pbpQualityForGame, playerKey, 'hos', 3, selectedSets);
        const setHitPct = (hosAgg && hosAgg[0] > 0)
          ? (hosAgg[1] - hosAgg[2]) / hosAgg[0] : 0;
        const setHitActive = !!(hosAgg && hosAgg[0] > 0);
        // DIG+ (GREAT%) and DIG% (GREAT + GOOD / total).
        // dig counter is [total, great, good, bad].
        const digAgg = aggregateAcrossSets(pbpQualityForGame, playerKey, 'dig', 4, selectedSets);
        const digPlus = (digAgg && digAgg[0] > 0) ? (digAgg[1] / digAgg[0]) : 0;
        const digPct  = (digAgg && digAgg[0] > 0) ? ((digAgg[1] + digAgg[2]) / digAgg[0]) : 0;
        const digActive = !!(digAgg && digAgg[0] > 0);
        const pbpLoading = !pbpQualityForGame && (sva > 0 || sta > 0 || (p.digs || 0) > 0);
        const cell = (label, val, active, fmt = v => v.toFixed(3)) => (
          <div className={`stat-cell ${active ? '' : 'stat-cell-dim'}`}>
            <div className="stat-num">{active ? fmt(val) : '—'}</div>
            <div className="stat-lbl">{label}</div>
          </div>
        );
        return (
          <>
            <div className="modal-section-lbl">EFFICIENCY</div>
            <div className="stat-eff-grid" style={{ borderBottom: 'none', paddingBottom: 0 }}>
              {cell('HIT%', p.hit_pct || 0, ta > 0)}
              {cell('SRV+',
                srvPlus,
                srvPlusActive,
                v => `${Math.round(v * 100)}%`)}
              {cell('REC%', recPct,         rca > 0)}
              {cell('SET HIT%',
                setHitPct,
                setHitActive,
                v => v.toFixed(3))}
              {cell('BLK+', blkPlus,        hasBlk && ns > 0, v => v.toFixed(2))}
              {cell('DIG+',
                digPlus,
                digActive,
                v => `${Math.round(v * 100)}%`)}
              {cell('DIG%',
                digPct,
                digActive,
                v => `${Math.round(v * 100)}%`)}
            </div>
            {pbpLoading && (
              <div style={{ fontSize: '0.55rem', color: 'var(--muted)', marginTop: '0.2rem', fontFamily: "'JetBrains Mono',monospace" }}>
                loading per-touch stats…
              </div>
            )}
          </>
        );
      })()}

      {/* Raw stats */}
      <div className="modal-section-lbl" style={{ marginTop: '0.5rem' }}>
        RAW STATS · {p.ns} SET{p.ns !== 1 ? 'S' : ''}
      </div>
      <div className="modal-raw-stats">
        {[
          ['K',    p.kills],
          ['E',    p.errors],
          ['TA',   p.total_attacks],
          ['HIT%', (p.hit_pct || 0).toFixed(3)],
          ['A',    p.assists],
          ['BHE',  p.ball_handling_errors],
          ['BS',   p.block_solos],
          ['BA',   p.block_assists],
          ['BE',   p.blocking_errors],
          ['D',    p.digs],
          ['RE',   p.reception_errors],
          ['Ace',  p.service_aces],
          ['SE',   p.service_errors],
        ].filter(([, v]) => v && v !== '0.000' && v !== 0).map(([lbl, v]) => (
          <div key={lbl} className="stat-cell">
            <div className="stat-num">{v}</div>
            <div className="stat-lbl">{lbl}</div>
          </div>
        ))}
      </div>

      {/* Opponent modifier context — the leverage note that used to live
          here was legacy v1 data that stopped feeding into GIS+ after
          Phase 7A dropped the SetLeverageModifier from the formula.
          Only the OPP RPI / modifier line is still meaningful. */}
      {p.oppRank ? (
        <div className="modal-lev-note">
          OPP RPI #{p.oppRank}
          {' · '}
          modifier {p.oppMod >= 1 ? '+' : ''}{((p.oppMod - 1) * 100).toFixed(1)}%
        </div>
      ) : null}
    </aside>,
    document.body
  );
}
