// Shared PBP-quality leader cells (REC%, SRV+, SET HIT%, BLK+) used
// across the Seasons, Players, and Teams tools. Each cell renders a
// single-value <td> with tier-colored background and a multi-line
// title tooltip that exposes the underlying classification breakdown
// on hover.
//
// Qualification convention (shared with the season-level builders):
//   - Below the per-cell threshold → dimmed italic + trailing asterisk
//     and the tooltip prefix "(below qualification threshold)".
//   - At or above → full color + bold.
//
// Tier thresholds mirror the Seasons tool's leader-cell colors so the
// three tools are visually interchangeable.

// Style helpers matching the PlayerLookup convention: dimmed italic +
// asterisk when the sample doesn't meet the qualification threshold,
// full color + bold when it does. Empty/absent data → dashed placeholder.
export const advSmallSampleStyle = (color) => ({
  textAlign: 'right', color, fontWeight: 500,
  opacity: 0.55, fontStyle: 'italic',
});
export const advQualifiedStyle = (color) => ({
  textAlign: 'right', color, fontWeight: 700,
});

export function RecCell({ rq }) {
  if (!rq || (rq.total || 0) === 0) {
    return <td style={{ textAlign: 'right', opacity: 0.5 }}>—</td>;
  }
  let color;
  if      (rq.greatPct >= 0.50) color = 'var(--green)';
  else if (rq.greatPct >= 0.40) color = 'var(--accent)';
  else if (rq.greatPct >= 0.30) color = 'var(--yellow)';
  else                          color = 'var(--red)';
  const style = rq.qualified ? advQualifiedStyle(color) : advSmallSampleStyle(color);
  const tooltip = [
    `${rq.total} receptions${rq.qualified ? '' : ' (below qualification threshold)'}`,
    `Great: ${rq.great} (${Math.round(rq.greatPct * 100)}%) — setter on 2nd, hitter killed on 3rd`,
    `Good:  ${rq.good} (${Math.round(rq.goodPct  * 100)}%) — setter on 2nd, rally continued`,
    `Bad:   ${rq.bad}  (${Math.round(rq.badPct   * 100)}%) — non-setter on 2nd, OR 3rd-touch attack blocked / errored`,
  ].join('\n');
  return (
    <td style={style} title={tooltip}>
      {Math.round(rq.greatPct * 100)}%{rq.qualified ? '' : '*'}
    </td>
  );
}

// SRV+: serve effective% = (ace + great) / total. "Great" here means
// the rally terminated in our favor by the 3rd touch after the
// reception. Tiers calibrated against the 2025 qualified-cohort
// distribution (avg 17.3%, top decile ≥ 25%).
export function ServeCell({ sq }) {
  if (!sq || (sq.total || 0) === 0) {
    return <td style={{ textAlign: 'right', opacity: 0.5 }}>—</td>;
  }
  let color;
  if      (sq.effectivePct >= 0.25) color = 'var(--green)';
  else if (sq.effectivePct >= 0.20) color = 'var(--accent)';
  else if (sq.effectivePct >= 0.15) color = 'var(--yellow)';
  else                              color = 'var(--red)';
  const style = sq.qualified ? advQualifiedStyle(color) : advSmallSampleStyle(color);
  const pct = (k) => Math.round((sq[k] || 0) * 100);
  const tooltip = [
    `${sq.total} serves${sq.qualified ? '' : ' (below qualification threshold)'}`,
    `Effective: ${sq.ace + sq.great} (${pct('effectivePct')}%) — ace + great`,
    `Ace:    ${sq.ace}    (${pct('acePct')}%) — direct point`,
    `Great:  ${sq.great}  (${pct('greatPct')}%) — we scored within 3 touches of reception`,
    `Good:   ${sq.good}   (${pct('goodPct')}%) — rally extended past 3rd touch after reception`,
    `Bad:    ${sq.bad}    (${pct('badPct')}%) — they scored within 3 touches of reception`,
    `Error:  ${sq.error}  (${pct('errorPct')}%) — service error`,
  ].join('\n');
  return (
    <td style={style} title={tooltip}>
      {pct('effectivePct')}%{sq.qualified ? '' : '*'}
    </td>
  );
}

// BLK+: net blocks per set, derived purely from box-score totals
//   (block_solos + 0.5 × block_assists - blocking_errors) / sets
// NCAA convention: solos count 1.0, assists 0.5 (split-credit), each
// error subtracts 1. Tier-coloring calibrated for D1 MBs — the
// position that actually blocks. Liberos / setters / six-rotation OHs
// who don't block at the net naturally trend low; that's accurate.
export function BlockCell({ value, sets, totals }) {
  if (!Number.isFinite(value)) {
    return <td style={{ textAlign: 'right', opacity: 0.5 }}>—</td>;
  }
  let color;
  if      (value >= 1.5) color = 'var(--green)';
  else if (value >= 1.0) color = 'var(--accent)';
  else if (value >= 0.5) color = 'var(--yellow)';
  else                   color = 'var(--red)';
  const qualified = (sets || 0) >= 50;
  const style = qualified ? advQualifiedStyle(color) : advSmallSampleStyle(color);
  const solos   = totals?.block_solos     || 0;
  const assists = totals?.block_assists   || 0;
  const errors  = totals?.blocking_errors || 0;
  const tooltip = [
    `${(solos + assists).toLocaleString()} blocks (${solos} solo, ${assists} assist) over ${sets} sets${qualified ? '' : ' (below qualification threshold)'}`,
    `Block errors: ${errors}`,
    `Formula: (solos + 0.5 × assists − errors) / sets`,
    `         = (${solos} + ${0.5 * assists} − ${errors}) / ${sets}`,
    `         = ${value.toFixed(2)} per set`,
  ].join('\n');
  return (
    <td style={style} title={tooltip}>
      {value.toFixed(2)}{qualified ? '' : '*'}
    </td>
  );
}

// DIG+ (GREAT% only — "transition kill rate"): fraction of digs that
// led to a KILL by us within the next two touches (direct-attack kill
// on 2nd touch OR setter-on-2nd + kill on 3rd). Tiers calibrated to
// the 2026 qualified distribution: avg 20%, top decile ~35%.
export function DigEffCell({ dq }) {
  if (!dq || (dq.total || 0) === 0) {
    return <td style={{ textAlign: 'right', opacity: 0.5 }}>—</td>;
  }
  let color;
  if      (dq.greatPct >= 0.35) color = 'var(--green)';
  else if (dq.greatPct >= 0.28) color = 'var(--accent)';
  else if (dq.greatPct >= 0.20) color = 'var(--yellow)';
  else                          color = 'var(--red)';
  const style = dq.qualified ? advQualifiedStyle(color) : advSmallSampleStyle(color);
  const pct = (k) => Math.round((dq[k] || 0) * 100);
  const tooltip = [
    `${dq.total} digs${dq.qualified ? '' : ' (below qualification threshold)'}`,
    `Great: ${dq.great} (${pct('greatPct')}%) — dig → kill by us within 2 touches`,
    `Good:  ${dq.good}  (${pct('goodPct')}%)  — setter on 2nd + our attack on 3rd, rally continues`,
    `Bad:   ${dq.bad}   (${pct('badPct')}%)   — non-setter 2nd, no 3rd-touch attack, or attack errored`,
  ].join('\n');
  return (
    <td style={style} title={tooltip}>
      {pct('greatPct')}%{dq.qualified ? '' : '*'}
    </td>
  );
}

// DIG% (GREAT + GOOD): fraction of digs that at least kept our offense
// alive — a kill, or an attack opportunity that didn't score but let
// the rally continue. Higher bar than DIG+ because GOOD is roughly 2x
// GREAT in volume; tiers scale up accordingly.
export function DigPctCell({ dq }) {
  if (!dq || (dq.total || 0) === 0 || dq.effectivePct == null) {
    return <td style={{ textAlign: 'right', opacity: 0.5 }}>—</td>;
  }
  let color;
  if      (dq.effectivePct >= 0.65) color = 'var(--green)';
  else if (dq.effectivePct >= 0.55) color = 'var(--accent)';
  else if (dq.effectivePct >= 0.45) color = 'var(--yellow)';
  else                              color = 'var(--red)';
  const style = dq.qualified ? advQualifiedStyle(color) : advSmallSampleStyle(color);
  const pct = (k) => Math.round((dq[k] || 0) * 100);
  const tooltip = [
    `${dq.total} digs${dq.qualified ? '' : ' (below qualification threshold)'}`,
    `Effective: ${dq.great + dq.good} (${pct('effectivePct')}%) — great + good (dig kept us in attacking shape)`,
    `  Great: ${dq.great} (${pct('greatPct')}%) — kill by us within 2 touches`,
    `  Good:  ${dq.good}  (${pct('goodPct')}%)  — setter + attack, rally continues`,
    `Bad:    ${dq.bad}   (${pct('badPct')}%)   — defense recovered but offense didn't materialize`,
  ].join('\n');
  return (
    <td style={style} title={tooltip}>
      {pct('effectivePct')}%{dq.qualified ? '' : '*'}
    </td>
  );
}

// SET HIT%: hitting % off this setter — (kills − errors) / attempts,
// counted over ATTACK touches that followed this player's SET touches.
// Measures how effectively the setter's hitters converted the balls
// this setter delivered. Tier colors match hitter HIT% norms (anything
// ≥.300 is strong). Hover surfaces hit breakdown + delivery breakdown.
export function SetCell({ sq }) {
  if (!sq || (sq.total || 0) === 0 || sq.hitPctOffSets == null) {
    return <td style={{ textAlign: 'right', opacity: 0.5 }}>—</td>;
  }
  let color;
  if      (sq.hitPctOffSets >= 0.350) color = 'var(--green)';
  else if (sq.hitPctOffSets >= 0.275) color = 'var(--accent)';
  else if (sq.hitPctOffSets >= 0.200) color = 'var(--yellow)';
  else                                color = 'var(--red)';
  const style = sq.qualified ? advQualifiedStyle(color) : advSmallSampleStyle(color);
  const pct = (k) => Math.round((sq[k] || 0) * 100);
  const hos = (sq.hosAttempts || 0);
  const kills = (sq.hosKills || 0);
  const errs  = (sq.hosErrors || 0);
  const tooltip = [
    `${hos} attacks off this setter's sets${sq.qualified ? '' : ' (below qualification threshold)'}`,
    `Hit %:   ${sq.hitPctOffSets.toFixed(3)} — (kills − errors) / attempts`,
    `  Kills:  ${kills}`,
    `  Errors: ${errs}`,
    ``,
    `Delivery (${sq.total} sets):`,
    `  Assist:  ${sq.great} (${pct('assistPct')}%) — set produced a kill`,
    `  Success: ${sq.great + sq.good} (${pct('successPct')}%) — set delivered for an attack`,
    `  Bad:     ${sq.bad}    (${pct('badPct')}%)    — no attack on next touch`,
    `  Error:   ${sq.error}  (${pct('errorPct')}%)  — set error terminal`,
  ].join('\n');
  return (
    <td style={style} title={tooltip}>
      {sq.hitPctOffSets.toFixed(3).replace(/^0/, '')}{sq.qualified ? '' : '*'}
    </td>
  );
}
