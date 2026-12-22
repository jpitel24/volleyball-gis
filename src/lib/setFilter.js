// Set-level filtering for the Games-tool toggle. Given a loaded
// player_setbox slice for one game + a list of selected set numbers,
// reconstructs each player's box-score line restricted to those sets
// and recomputes GIS / GIS+ / pGIS against the subset.
//
// Baselines in pGIS_tables are keyed by ns ∈ {3,4,5}. A single-set or
// two-set subset falls below that minimum — pGIS returns null for
// those, and the UI dims the pGIS column. GIS / GIS+ are well-defined
// at any ns ≥ 1 because the formula is a per-set rate.

import { computeCategoryGIS, computePGIS } from './gis.js';

// MUST stay in sync with STAT_ORDER in scripts/build_player_setbox.py.
const SETBOX_STAT_ORDER = [
  'k', 'e', 'ta', 'a', 'bs', 'ba', 'be', 'bhe',
  'd', 're', 'ra', 'sa', 'se', 'ste',
];
const idx = Object.fromEntries(SETBOX_STAT_ORDER.map((k, i) => [k, i]));

function playerKey(p) {
  if (!p?.name || !p?.team) return null;
  return `${p.name.toLowerCase().trim()}|${p.team.toLowerCase().trim()}`;
}

// Sum the setbox arrays for one player across `selectedSets`. Returns
// a stat object (not an array). All counters default to 0.
function sumSetbox(setboxForGame, pk, selectedSets) {
  const out = SETBOX_STAT_ORDER.reduce((a, s) => (a[s] = 0, a), {});
  if (!setboxForGame || !pk) return out;
  for (const sn of selectedSets) {
    const arr = setboxForGame[String(sn)]?.[pk];
    if (!arr) continue;
    for (const s of SETBOX_STAT_ORDER) out[s] += (arr[idx[s]] || 0);
  }
  return out;
}

// Pull a per-player (set_attempts, serve_attempts) pair from the
// pbp_quality file across selected sets. setbox tracks neither of
// those because the pbp_quality file already has them — `set[0]` is
// the set-attempt count and `srv[0]` is the serve-attempt count.
function sumPbpAttempts(pbpQualityForGame, pk, selectedSets) {
  let setAttempts = 0, serveAttempts = 0;
  if (!pbpQualityForGame || !pk) return { setAttempts, serveAttempts };
  for (const sn of selectedSets) {
    const entry = pbpQualityForGame[String(sn)]?.[pk];
    if (!entry) continue;
    setAttempts   += entry.set?.[0] || 0;
    serveAttempts += entry.srv?.[0] || 0;
  }
  return { setAttempts, serveAttempts };
}

// `selectedSets` is an array of 1-indexed set numbers (e.g. [1, 3]).
// `original` is the match-level mg.players array from computeGIS.
export function filterPlayersBySets({
  original, setboxForGame, pbpQualityForGame, selectedSets, pgisTables,
}) {
  if (!selectedSets || !selectedSets.length) return original;
  const ns = selectedSets.length;

  return original.map(p => {
    const pk = playerKey(p);
    const s  = sumSetbox(setboxForGame, pk, selectedSets);
    const { setAttempts, serveAttempts } = sumPbpAttempts(pbpQualityForGame, pk, selectedSets);

    const kills = s.k, errors = s.e, totalAttacks = s.ta;
    const hitPct = totalAttacks > 0 ? (kills - errors) / totalAttacks : 0;

    // Match the field names that computeCategoryGIS / POS_W / ERR_W
    // read, so the GIS formula runs identically against this subset.
    const filtered = {
      ...p,
      kills,
      errors,
      total_attacks:        totalAttacks,
      hit_pct:              hitPct,
      assists:              s.a,
      service_aces:         s.sa,
      service_errors:       s.se,
      serve_attempts:       serveAttempts,
      reception_errors:     s.re,
      reception_attempts:   s.ra,
      set_errors:           s.ste,
      set_attempts:         setAttempts,
      digs:                 s.d,
      block_solos:          s.bs,
      block_assists:        s.ba,
      blocking_errors:      s.be,
      ball_handling_errors: s.bhe,
      sets:                 ns,
      ns,
    };

    // Reuse the player's match-level avgLev and oppMod — we're not
    // trying to recompute leverage per selected set (those modifiers
    // are match-level attributes anyway).
    const cats = computeCategoryGIS(filtered, ns, p.avgLev ?? 1.0, p.oppMod ?? 1.0);
    // computeCategoryGIS returns per-set rates. The displayed p.gis /
    // p.gisPlus in the UI are per-match totals (the full-match path
    // overlays values from gis_plus_observations.csv which are already
    // match-total). Multiply by ns here to match that convention, so
    // category-contribution rescaling in the inspector stays consistent.
    const perSetGis         = cats.reduce((a, c) => a + c.gis,        0);
    const perSetGisPlus     = cats.reduce((a, c) => a + c.gisPlus,    0);
    const perSetGisNeutral  = cats.reduce((a, c) => a + c.gisNeutral, 0);
    const gis        = perSetGis        * ns;
    const gisPlus    = perSetGisPlus    * ns;
    const gisNeutral = perSetGisNeutral * ns;
    // pGIS baseline tables only cover ns ∈ {3,4,5}. For subsets below
    // that threshold, return null — the UI dims the column and shows
    // a "≥3 sets needed" hint. Baseline lookup uses the per-set rate
    // (gisPlus / ns), same as the full-match overlay path does.
    const pGIS = (ns >= 3) ? computePGIS(perSetGisPlus, p.position, ns, pgisTables) : null;

    return {
      ...filtered,
      gis, gisPlus, gisNeutral, pGIS,
    };
  });
}
