import { useEffect, useMemo, useState } from 'react';
import { useData } from '../lib/DataContext.jsx';
import { loadPlayerIndex, isP4, P4_CONFERENCES } from '../lib/playerIndex.js';
import { posColor, pgisLabel, posGroup, COL_TIPS } from '../lib/gis.js';
import { useStickyYear } from '../lib/useStickyYear.js';
import { getUrlFilter, useSyncUrlFilter } from '../lib/urlFilters.js';
import TeamChip from './TeamChip.jsx';

const MAX_RESULTS = 100;

const YEAR_FILTERS = [
  { id: 'ALL',  label: 'All-Time' },
  { id: '2026', label: '2026' },
  { id: '2025', label: '2025' },
  { id: '2024', label: '2024' },
  { id: '2023', label: '2023' },
  { id: '2022', label: '2022' },
];

const POS_FILTERS = [
  { id: 'ALL', label: 'All' },
  { id: 'OH',  label: 'OH/RS' },
  { id: 'MB',  label: 'MB' },
  { id: 'S',   label: 'S' },
  { id: 'L',   label: 'L/DS' },
];

const T50_MIN_OPTIONS = [
  { id: 0,  label: 'Any' },
  { id: 1,  label: '1+' },
  { id: 3,  label: '3+' },
  { id: 5,  label: '5+' },
  { id: 10, label: '10+' },
  { id: 15, label: '15+' },
];

const SORT_OPTIONS = [
  { id: 'gisPlus',    label: 'GIS+' },
  { id: 'pGIS',       label: 'pGIS' },
  { id: 't50GisPlus', label: 'T50 GIS+' },
  { id: 't50PGis',    label: 'T50 pGIS' },
  { id: 'rec',        label: 'REC%' },
  { id: 'srv',        label: 'SRV+' },
  { id: 'setHit',     label: 'SET HIT%' },
  { id: 'blk',        label: 'BLK+' },
];

function fmt(v, d = 2) {
  if (v == null || !Number.isFinite(v)) return '—';
  return v.toFixed(d);
}

function PGISCell({ v }) {
  if (v == null || !Number.isFinite(v)) return <td style={{ textAlign: 'right' }}>—</td>;
  const [, cls] = pgisLabel(v);
  return (
    <td style={{ textAlign: 'right' }}>
      <span className={`pb-chip pgis-${cls}`} style={{ fontSize: '0.6rem' }}>
        {v.toFixed(1)}
      </span>
    </td>
  );
}

// Compact tier-colored cells for the leaderboard. Same coloring rules
// as PlayerLookup's RecCell / ServeCell / SetCell / BlockCell — kept
// inline here because the leaderboard cells are smaller and don't need
// the per-row hover tooltips.
function tierColor(value, thresholds) {
  if (!Number.isFinite(value)) return 'var(--muted)';
  if (value >= thresholds[0]) return 'var(--green)';
  if (value >= thresholds[1]) return 'var(--accent)';
  if (value >= thresholds[2]) return 'var(--yellow)';
  return 'var(--red)';
}
// Small-sample rendering: when a player has SOME data but hasn't hit
// the qualification threshold, show the value dimmed + italicized (with
// a "*" suffix indicating unofficial) instead of an em-dash. Prevents
// the tool from feeling broken at season start when nobody has yet
// accumulated enough attempts to qualify.
const smallSampleStyle = (color) => ({
  textAlign: 'right', color, fontWeight: 500,
  opacity: 0.55, fontStyle: 'italic',
});
const qualifiedStyle = (color) => ({
  textAlign: 'right', color, fontWeight: 700,
});

function RecLeaderCell({ rq }) {
  if (!rq || (rq.total || 0) === 0) return <td style={{ textAlign: 'right', opacity: 0.5 }}>—</td>;
  const color = tierColor(rq.greatPct, [0.50, 0.40, 0.30]);
  const style = rq.qualified ? qualifiedStyle(color) : smallSampleStyle(color);
  return <td style={style} title={`${rq.total} receptions`}>{Math.round(rq.greatPct * 100)}%{rq.qualified ? '' : '*'}</td>;
}
function SrvLeaderCell({ sq }) {
  if (!sq || (sq.total || 0) === 0) return <td style={{ textAlign: 'right', opacity: 0.5 }}>—</td>;
  const color = tierColor(sq.effectivePct, [0.25, 0.20, 0.15]);
  const style = sq.qualified ? qualifiedStyle(color) : smallSampleStyle(color);
  return <td style={style} title={`${sq.total} serves`}>{Math.round(sq.effectivePct * 100)}%{sq.qualified ? '' : '*'}</td>;
}
function SetHitLeaderCell({ sq }) {
  if (!sq || (sq.total || 0) === 0 || sq.hitPctOffSets == null) {
    return <td style={{ textAlign: 'right', opacity: 0.5 }}>—</td>;
  }
  const color = tierColor(sq.hitPctOffSets, [0.350, 0.275, 0.200]);
  const style = sq.qualified ? qualifiedStyle(color) : smallSampleStyle(color);
  return (
    <td style={style} title={`${sq.hosAttempts || 0} attacks off this setter's sets`}>
      {sq.hitPctOffSets.toFixed(3).replace(/^0/, '')}{sq.qualified ? '' : '*'}
    </td>
  );
}
function BlkLeaderCell({ value, sets }) {
  if (!Number.isFinite(value)) return <td style={{ textAlign: 'right', opacity: 0.5 }}>—</td>;
  const color = tierColor(value, [1.5, 1.0, 0.5]);
  const qualified = (sets || 0) >= 50;
  const style = qualified ? qualifiedStyle(color) : smallSampleStyle(color);
  return <td style={style} title={`${sets} sets`}>{value.toFixed(2)}{qualified ? '' : '*'}</td>;
}

// Build a flat list of rows, one per (player × season). All-Time mode
// emits every qualifying season across 2022-2025, so a transfer like
// Torrey Stafford shows as three rows (two Pitt seasons + one Texas).
// Year-specific mode filters to just that year's rows.
// Constant filter: a player must have appeared in at least this fraction
// of their team's games to chart on the leaderboard. Without it, one-game
// cameos with a single huge match dominate the all-time pGIS view (the
// season pGIS is the simple average of per-match pGIS, so 1-of-1 = pure
// outlier production).
const MIN_TEAM_GAME_SHARE = 0.75;

function buildRows(players, year) {
  const rows = [];
  const targetYear = year === 'ALL' ? null : parseInt(year, 10);
  for (const p of players) {
    for (const s of p.seasons) {
      if (!s.games) continue;
      if (targetYear !== null && s.year !== targetYear) continue;
      // Skip seasons where the player didn't show up for ≥75% of the
      // team's slate. teamGames=0 means we couldn't resolve the team's
      // schedule (rare; treat as a fail-closed skip).
      if (!s.teamGames || s.games / s.teamGames < MIN_TEAM_GAME_SHARE) continue;
      rows.push({
        playerKey:      p.key,
        name:           p.name,
        team:           s.team || p.team,
        conference:     s.conference || '',
        position:       s.position || p.position,
        year:           s.year,
        games:          s.games,
        sets:           s.sets,
        teamGames:      s.teamGames,
        totals:         s.totals,
        gis:            s.gis,
        gisPlus:        s.gisPlus,
        pGIS:           s.pGIS,
        t50:            s.t50,
        inConf:         s.inConf,
        recQuality:     s.recQuality,
        srvQuality:     s.srvQuality,
        setQuality:     s.setQuality,
        blockEffPerSet: s.blockEffPerSet,
      });
    }
  }
  return rows;
}

export default function SeasonLookup() {
  const { pgisTables, rpiByYear, receptionQuality, serveQuality, setQuality, loading } = useData();
  const [index, setIndex]            = useState(null);
  const [indexErr, setIndexErr]      = useState(null);
  const [buildingIndex, setBuilding] = useState(false);

  // Season Browser's year selector accepts 'ALL' (cross-season leaderboard)
  // in addition to numeric years, so we keep it as a string here. The shared
  // sticky year (also used by Games/Teams) stays numeric — we hydrate from
  // it on mount and write back when the user picks a specific year, but the
  // 'ALL' pick stays local.
  const [sharedYear, setSharedYear] = useStickyYear(2026);
  // Initial filter state prefers URL query params over defaults so that
  // a copy-pasted /seasons?year=2024&pos=MB&conf=SEC link reproduces
  // the exact view the sender saw. Each filter also gets a useSyncUrlFilter
  // below so subsequent user changes are mirrored back to the URL.
  const [year, setYearState] = useState(() =>
    getUrlFilter('year') ?? String(sharedYear)
  );
  const setYear = (next) => {
    setYearState(next);
    if (next !== 'ALL') {
      const n = parseInt(next, 10);
      if (Number.isFinite(n)) setSharedYear(n);
    }
  };
  const [posFilter,  setPosFilter]  = useState(() => getUrlFilter('pos')  ?? 'ALL');
  const [minT50,     setMinT50]     = useState(() => {
    const v = parseInt(getUrlFilter('t50') ?? '0', 10);
    return Number.isFinite(v) ? v : 0;
  });
  const [sortBy,     setSortBy]     = useState(() => getUrlFilter('sort') ?? 'gisPlus');
  // Conference filter: 'ALL' | 'P4' | 'NON_P4' | any specific conference label
  const [confFilter, setConfFilter] = useState(() => getUrlFilter('conf') ?? 'ALL');
  // Team filter: 'ALL' | any specific team name. Restricted to teams within
  // the current conference filter — picking a conference shrinks the team
  // dropdown to that conference's rosters.
  const [teamFilter, setTeamFilter] = useState(() => getUrlFilter('team') ?? 'ALL');

  // Mirror filter state → URL query string (writeReplace so back/forward
  // history isn't cluttered with every filter tweak).
  useSyncUrlFilter('year', year,       String(sharedYear));
  useSyncUrlFilter('pos',  posFilter,  'ALL');
  useSyncUrlFilter('t50',  minT50,     0);
  useSyncUrlFilter('sort', sortBy,     'gisPlus');
  useSyncUrlFilter('conf', confFilter, 'ALL');
  useSyncUrlFilter('team', teamFilter, 'ALL');

  useEffect(() => {
    if (loading || !pgisTables) return;
    let cancelled = false;
    setBuilding(true);
    loadPlayerIndex(pgisTables, rpiByYear, receptionQuality, serveQuality, setQuality)
      .then(idx => { if (!cancelled) { setIndex(idx); setBuilding(false); } })
      .catch(err => { if (!cancelled) { setIndexErr(err?.message || String(err)); setBuilding(false); } });
    return () => { cancelled = true; };
  }, [loading, pgisTables, rpiByYear, receptionQuality, serveQuality, setQuality]);

  const allRows = useMemo(() => {
    if (!index) return [];
    return buildRows(index.players, year);
  }, [index, year]);

  // Union of every conference seen for the selected year, sorted for
  // the filter dropdown. Rebuilt when the year changes.
  const yearConferences = useMemo(() => {
    const set = new Set();
    for (const r of allRows) if (r.conference) set.add(r.conference);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allRows]);

  // Teams available in the current (year, conference) slice. Applying the
  // conference filter first means picking "SEC" narrows the team dropdown
  // to just SEC schools — the "click a conference, then a team in it"
  // flow the user asked for.
  const availableTeams = useMemo(() => {
    const set = new Set();
    for (const r of allRows) {
      if (!r.team) continue;
      if (confFilter !== 'ALL') {
        if (confFilter === 'P4' && !isP4(r.conference)) continue;
        if (confFilter === 'NON_P4' && isP4(r.conference)) continue;
        if (confFilter !== 'P4' && confFilter !== 'NON_P4'
            && r.conference !== confFilter) continue;
      }
      set.add(r.team);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allRows, confFilter]);

  // If the current team pick is no longer in the (year, conference) slice,
  // fall back to ALL so the leaderboard doesn't silently empty out.
  useEffect(() => {
    if (teamFilter !== 'ALL' && !availableTeams.includes(teamFilter)) {
      setTeamFilter('ALL');
    }
  }, [availableTeams, teamFilter]);

  const filtered = useMemo(() => {
    const rows = allRows.filter(r => {
      if (posFilter !== 'ALL' && posGroup(r.position) !== posFilter) return false;
      if (minT50 > 0) {
        const g = r.t50?.games || 0;
        if (g < minT50) return false;
      }
      if (confFilter !== 'ALL') {
        if (confFilter === 'P4' && !isP4(r.conference)) return false;
        if (confFilter === 'NON_P4' && isP4(r.conference)) return false;
        if (confFilter !== 'P4' && confFilter !== 'NON_P4'
            && r.conference !== confFilter) return false;
      }
      if (teamFilter !== 'ALL' && r.team !== teamFilter) return false;
      return true;
    });
    const get = (r) => {
      if (sortBy === 'gisPlus')     return r.gisPlus || 0;
      if (sortBy === 'pGIS')        return r.pGIS    || 0;
      if (sortBy === 't50GisPlus')  return r.t50?.gisPlus ?? -Infinity;
      if (sortBy === 't50PGis')     return r.t50?.pGIS    ?? -Infinity;
      // Unqualified PBP-derived metrics fall to -Infinity so they
      // sink to the bottom rather than competing with real numbers.
      if (sortBy === 'rec')         return r.recQuality?.qualified ? r.recQuality.greatPct     : -Infinity;
      if (sortBy === 'srv')         return r.srvQuality?.qualified ? r.srvQuality.effectivePct : -Infinity;
      if (sortBy === 'setHit')      return (r.setQuality?.qualified && r.setQuality.hitPctOffSets != null) ? r.setQuality.hitPctOffSets : -Infinity;
      if (sortBy === 'blk') {
        if (!Number.isFinite(r.blockEffPerSet) || (r.sets || 0) < 50) return -Infinity;
        return r.blockEffPerSet;
      }
      return 0;
    };
    rows.sort((a, b) => get(b) - get(a));
    return rows;
  }, [allRows, posFilter, minT50, sortBy, confFilter, teamFilter]);

  const visible  = filtered.slice(0, MAX_RESULTS);
  const totalHits = filtered.length;

  // Computer All-American team picks. AVCA-style position mix
  // (3 OH, 2 MB, 1 S, 1 L — 7 total) chosen by:
  //   1. Eligibility — must have at least AA_MIN_T50_GAMES games vs.
  //      RPI Top-50 opponents that season (the "showed up against good
  //      teams" filter — pure pGIS without this lets cupcake-schedule
  //      stars chart even though pGIS already opponent-adjusts).
  //   2. Hybrid score — AA_W_OVERALL × season pGIS
  //                   + AA_W_T50     × season T50 pGIS.
  //      Rewards consistency over the full slate AND production
  //      specifically against elite opponents.
  // Career picks (All-Time) need a different aggregation; for now the
  // panel only renders for a specific year.
  const allAmericans = useMemo(() => {
    if (!index || year === 'ALL') return null;
    const AA_W_OVERALL   = 0.60;
    const AA_W_T50       = 0.40;
    const K_T50_GAMES    = 0.05;   // additive bonus per T50 game played
    const T50_TRUST_FULL_SHARE = 0.33;  // fraction of games vs T50 at which T50 pGIS is fully trusted

    // No hard T50-games gate. The 75% team-games filter in buildRows()
    // is the only qualification. Small-sample T50 pGIS is shrunk toward
    // zero via the trust weight, so a mid-major with one lucky T50
    // performance can't leapfrog a real P4 season, and a 0-T50 player
    // naturally scores low enough to fall out of the AA cohort.
    //
    // Trust is a SHARE, not a raw count. A player whose T50 games are
    // ≥33% of their total games gets full trust in their T50 pGIS;
    // below that, trust degrades linearly. Using the share means a
    // P4 regular who plays 13 T50 games out of ~24 (54%) isn't
    // penalized vs a high-volume P4 schedule player who plays 19 T50
    // games out of ~27 (70%) — both saw enough top-tier reps to
    // trust the number. A raw-count cap would overweight sheer
    // T50-game volume, which is partly a scheduling artifact.
    const byBucket = { OH: [], MB: [], S: [], L: [] };
    for (const r of allRows) {
      const grp = posGroup(r.position);
      if (!grp || !byBucket[grp]) continue;
      if (!Number.isFinite(r.pGIS)) continue;
      const t50Games = r.t50?.games || 0;
      const t50PGis  = Number.isFinite(r.t50?.pGIS) ? r.t50.pGIS : 0;
      const totalG   = r.games || 0;
      const t50Share = totalG > 0 ? t50Games / totalG : 0;
      const trust    = Math.min(t50Share / T50_TRUST_FULL_SHARE, 1.0);
      const effT50   = t50PGis * trust;
      byBucket[grp].push({
        ...r,
        aaScore: AA_W_OVERALL * r.pGIS
               + AA_W_T50 * effT50
               + K_T50_GAMES * t50Games,
      });
    }
    for (const k of Object.keys(byBucket)) {
      byBucket[k].sort((a, b) => (b.aaScore || 0) - (a.aaScore || 0));
    }
    // Slot template — reused for both teams. Index into each bucket
    // shifts by 7 between teams (3 OH, 2 MB, 1 S, 1 L).
    const teamFor = (offsets) => [
      { slot: 'OH', pick: byBucket.OH[offsets.OH    ] },
      { slot: 'OH', pick: byBucket.OH[offsets.OH + 1] },
      { slot: 'OH', pick: byBucket.OH[offsets.OH + 2] },
      { slot: 'MB', pick: byBucket.MB[offsets.MB    ] },
      { slot: 'MB', pick: byBucket.MB[offsets.MB + 1] },
      { slot: 'S',  pick: byBucket.S [offsets.S     ] },
      { slot: 'L',  pick: byBucket.L [offsets.L     ] },
    ].filter(s => s.pick);

    const firstTeam  = teamFor({ OH: 0, MB: 0, S: 0, L: 0 });
    const secondTeam = teamFor({ OH: 3, MB: 2, S: 1, L: 1 });

    // ── Player of the Year picks ─────────────────────────────────────
    // Same aaScore, computed across every position bucket. We take the
    // single leader as the POY, the next 4 as the "watch list" (a hedge
    // against small-margin picks — reader can see who else was in the
    // conversation), and the position leaders of each bucket as class
    // awards (AVCA-style Watson / Best Setter analog).
    const allScored = [
      ...byBucket.OH, ...byBucket.MB, ...byBucket.S, ...byBucket.L,
    ].sort((a, b) => (b.aaScore || 0) - (a.aaScore || 0));
    const poy       = allScored[0] || null;
    const poyWatch  = allScored.slice(1, 5);
    const positionAwards = [
      { slot: 'S',  label: 'Setter',        pick: byBucket.S[0]  },
      { slot: 'OH', label: 'Outside Hitter', pick: byBucket.OH[0] },
      { slot: 'MB', label: 'Middle Blocker', pick: byBucket.MB[0] },
      { slot: 'L',  label: 'Libero / DS',    pick: byBucket.L[0]  },
    ].filter(a => a.pick);
    return { firstTeam, secondTeam, poy, poyWatch, positionAwards };
  }, [index, allRows, year]);

  // Conference-scoped awards. Only computes when a specific conference
  // is picked (not ALL / P4 / Non-P4). Same slot structure as the
  // national panels, but scored with intra-conference games instead of
  // T50 games — the user asked that the "quality of competition" input
  // be dropped for conference views (T50 collapses to zero for most
  // non-P4 conferences and would silently penalize their best players).
  const isSpecificConf = confFilter !== 'ALL'
    && confFilter !== 'P4' && confFilter !== 'NON_P4';
  const allConferenceTeams = useMemo(() => {
    if (!index || year === 'ALL' || !isSpecificConf) return null;
    const AC_W_OVERALL   = 0.60;
    const AC_W_INCONF    = 0.40;
    const K_INCONF_GAMES = 0.05;
    // Full in-conference trust at 10 games — most conferences play
    // 14-18 league matches, so a player with 10+ is a full-season
    // conference performer. Lower than T50's 20 because conference
    // slates are shorter than cross-field "games vs top-50 anyone".
    const INCONF_TRUST_FULL = 10;

    const byBucket = { OH: [], MB: [], S: [], L: [] };
    for (const r of allRows) {
      if (r.conference !== confFilter) continue;
      const grp = posGroup(r.position);
      if (!grp || !byBucket[grp]) continue;
      if (!Number.isFinite(r.pGIS)) continue;
      const inConfGames = r.inConf?.games || 0;
      const inConfPGis  = Number.isFinite(r.inConf?.pGIS) ? r.inConf.pGIS : 0;
      const trust       = Math.min(inConfGames / INCONF_TRUST_FULL, 1.0);
      const effInConf   = inConfPGis * trust;
      byBucket[grp].push({
        ...r,
        acScore: AC_W_OVERALL * r.pGIS
               + AC_W_INCONF  * effInConf
               + K_INCONF_GAMES * inConfGames,
      });
    }
    for (const k of Object.keys(byBucket)) {
      byBucket[k].sort((a, b) => (b.acScore || 0) - (a.acScore || 0));
    }
    const teamFor = (offsets) => [
      { slot: 'OH', pick: byBucket.OH[offsets.OH    ] },
      { slot: 'OH', pick: byBucket.OH[offsets.OH + 1] },
      { slot: 'OH', pick: byBucket.OH[offsets.OH + 2] },
      { slot: 'MB', pick: byBucket.MB[offsets.MB    ] },
      { slot: 'MB', pick: byBucket.MB[offsets.MB + 1] },
      { slot: 'S',  pick: byBucket.S [offsets.S     ] },
      { slot: 'L',  pick: byBucket.L [offsets.L     ] },
    ].filter(s => s.pick);
    const firstTeam  = teamFor({ OH: 0, MB: 0, S: 0, L: 0 });
    const secondTeam = teamFor({ OH: 3, MB: 2, S: 1, L: 1 });

    const allScored = [
      ...byBucket.OH, ...byBucket.MB, ...byBucket.S, ...byBucket.L,
    ].sort((a, b) => (b.acScore || 0) - (a.acScore || 0));
    const poy       = allScored[0] || null;
    const poyWatch  = allScored.slice(1, 5);
    const positionAwards = [
      { slot: 'S',  label: 'Setter',         pick: byBucket.S[0]  },
      { slot: 'OH', label: 'Outside Hitter', pick: byBucket.OH[0] },
      { slot: 'MB', label: 'Middle Blocker', pick: byBucket.MB[0] },
      { slot: 'L',  label: 'Libero / DS',    pick: byBucket.L[0]  },
    ].filter(a => a.pick);
    return { firstTeam, secondTeam, poy, poyWatch, positionAwards };
  }, [index, allRows, year, isSpecificConf, confFilter]);

  return (
    <>
      <aside className="tool-sidebar">
        <div className="tool-sidebar-title">Seasons</div>
        <div className="tool-sidebar-section">
          <div className="tool-sidebar-label">Season</div>
          <div className="tool-sidebar-pills">
            {YEAR_FILTERS.map(f => (
              <button
                key={f.id}
                type="button"
                className={`gl-mode-btn${year === f.id ? ' active' : ''}`}
                onClick={() => setYear(f.id)}
                disabled={buildingIndex || !index}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
        <div className="tool-sidebar-section">
          <div className="tool-sidebar-label">Position</div>
          <div className="tool-sidebar-pills">
            {POS_FILTERS.map(f => (
              <button
                key={f.id}
                type="button"
                className={`gl-mode-btn${posFilter === f.id ? ' active' : ''}`}
                onClick={() => setPosFilter(f.id)}
                disabled={buildingIndex || !index}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
        <div className="tool-sidebar-section">
          <div className="tool-sidebar-label">Conference</div>
          <select
            value={confFilter}
            onChange={(e) => setConfFilter(e.target.value)}
            disabled={buildingIndex || !index}
            style={{
              width: '100%',
              padding: '0.4rem 0.5rem',
              background: 'var(--panel-2)',
              color: 'var(--fg)',
              border: '1px solid var(--border)',
              borderRadius: 4,
              fontFamily: "'JetBrains Mono', monospace",
              fontSize: '0.78rem',
            }}
          >
            <option value="ALL">All Conferences</option>
            <option value="P4">Power 4 (ACC, B10, B12, SEC, Pac-12)</option>
            <option value="NON_P4">Non-Power 4</option>
            <option disabled>──────────</option>
            {yearConferences.map(c => (
              <option key={c} value={c}>
                {c}{P4_CONFERENCES.has(c) ? '  ★' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="tool-sidebar-section">
          <div className="tool-sidebar-label">Team</div>
          <select
            value={teamFilter}
            onChange={(e) => setTeamFilter(e.target.value)}
            disabled={buildingIndex || !index}
            style={{
              width: '100%',
              padding: '0.4rem 0.5rem',
              background: 'var(--panel-2)',
              color: 'var(--fg)',
              border: '1px solid var(--border)',
              borderRadius: 4,
              fontFamily: "'JetBrains Mono', monospace",
              fontSize: '0.78rem',
            }}
          >
            <option value="ALL">
              All Teams{confFilter !== 'ALL' ? ` (${availableTeams.length})` : ''}
            </option>
            {availableTeams.length > 0 && <option disabled>──────────</option>}
            {availableTeams.map(t => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>
        </div>
        <div className="tool-sidebar-section">
          <div className="tool-sidebar-label">Min T50 Games</div>
          <div className="tool-sidebar-pills">
            {T50_MIN_OPTIONS.map(o => (
              <button
                key={o.id}
                type="button"
                className={`gl-mode-btn${minT50 === o.id ? ' active' : ''}`}
                onClick={() => setMinT50(o.id)}
                disabled={buildingIndex || !index}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
        <div className="tool-sidebar-section">
          <div className="tool-sidebar-label">Sort</div>
          <div className="tool-sidebar-pills">
            {SORT_OPTIONS.map(o => (
              <button
                key={o.id}
                type="button"
                className={`gl-mode-btn${sortBy === o.id ? ' active' : ''}`}
                onClick={() => setSortBy(o.id)}
                disabled={buildingIndex || !index}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      </aside>

      <main className="tool-main">
        <div className="page-title-row">
          <h1 className="page-title">Season Browser</h1>
          <div className="page-sub">
            Rank D1 players by GIS+ or pGIS, filtered by year, position group, and
            minimum games vs RPI Top-50 opponents. Players must have appeared in
            ≥75% of their team's games to chart.
          </div>
        </div>

      <div className="gb-status">
        {loading && <><div className="spinner" /> Loading baselines…</>}
        {!loading && buildingIndex && <><div className="spinner" /> Building player index…</>}
        {indexErr && <span style={{ color: '#f43f5e' }}>Error: {indexErr}</span>}
        {index && !buildingIndex && (
          <>
            {totalHits.toLocaleString()} player-season{totalHits === 1 ? '' : 's'}
            {year === 'ALL' ? ' (2022–present)' : ` · ${year}`}
            {posFilter !== 'ALL' && ` · ${POS_FILTERS.find(f => f.id === posFilter).label}`}
            {confFilter !== 'ALL' && ` · ${confFilter === 'P4' ? 'Power 4'
                                        : confFilter === 'NON_P4' ? 'Non-P4'
                                        : confFilter}`}
            {minT50 > 0 && ` · ${minT50}+ T50 G`}
            {totalHits > MAX_RESULTS && ` — showing top ${MAX_RESULTS}`}
          </>
        )}
      </div>

      {(() => {
        // When a specific conference is picked, swap the national
        // All-American / POY panels for conference-scoped equivalents.
        // P4 and Non-P4 keep showing the national panels (treated as
        // leaderboard filters, not conference designations).
        const useConfAwards = isSpecificConf && allConferenceTeams;
        const awards        = useConfAwards ? allConferenceTeams : allAmericans;
        const scoreKey      = useConfAwards ? 'acScore' : 'aaScore';
        const scoreLbl      = useConfAwards ? 'acScore' : 'aaScore';
        const qualLbl       = useConfAwards ? 'Conf'    : 'T50';
        const qualStats     = useConfAwards
          ? (r) => r.inConf
          : (r) => r.t50;
        const qualPGisLbl   = useConfAwards ? 'Conf pGIS' : 'T50 pGIS';
        const poyEyebrow    = useConfAwards
          ? `${year} Computer ${confFilter} Player of the Year`
          : `${year} Computer Player of the Year`;
        const aaTitle       = useConfAwards
          ? `${year} Computer All-${confFilter} Teams`
          : `${year} Computer All-American Teams`;
        const aaSub         = useConfAwards
          ? `≥75% team games · 0.6 × pGIS + 0.4 × trust(Conf) × Conf pGIS + 0.05 × Conf games · 3 OH · 2 MB · 1 S · 1 L`
          : `≥75% team games · 0.6 × pGIS + 0.4 × trust(T50 share ≥ 33%) × T50 pGIS + 0.05 × T50 games · 3 OH · 2 MB · 1 S · 1 L`;

        if (!awards) return null;

        return (
          <>
            {awards.poy && (
              <div className="poy-panel">
                <div className="poy-header">
                  <div className="poy-eyebrow">{poyEyebrow}</div>
                  <div className="poy-name-row">
                    <span className="poy-slot"
                          style={{ color: posColor(awards.poy.position),
                                   borderColor: posColor(awards.poy.position) }}>
                      {posGroup(awards.poy.position)}
                    </span>
                    <span className="poy-name">{awards.poy.name}</span>
                    <span className="poy-team">
                      <TeamChip team={awards.poy.team} />
                      {awards.poy.team}
                    </span>
                  </div>
                  <div className="poy-stats">
                    <span style={{ color: 'var(--pgis)' }}>pGIS <strong>{awards.poy.pGIS.toFixed(1)}</strong></span>
                    <span style={{ color: 'var(--gisplus)' }}><strong>{awards.poy.gisPlus.toFixed(2)}</strong> GIS+/S</span>
                    <span style={{ color: 'var(--muted)' }}>
                      {qualPGisLbl} <strong>{Number.isFinite(qualStats(awards.poy)?.pGIS) ? qualStats(awards.poy).pGIS.toFixed(1) : '—'}</strong>
                      <span style={{ opacity: 0.65 }}> · {qualStats(awards.poy)?.games || 0}G</span>
                    </span>
                    <span style={{ color: 'var(--muted)' }}>
                      {scoreLbl} <strong>{awards.poy[scoreKey].toFixed(2)}</strong>
                    </span>
                  </div>
                </div>

                {awards.poyWatch.length > 0 && (
                  <div className="poy-watch">
                    <div className="poy-watch-label">POY Watch</div>
                    <ol className="poy-watch-list">
                      {awards.poyWatch.map((r, i) => (
                        <li key={r.playerKey + '_' + r.year}>
                          <span className="poy-watch-rank">#{i + 2}</span>
                          <span className="poy-watch-slot" style={{ color: posColor(r.position) }}>{posGroup(r.position)}</span>
                          <span className="poy-watch-name">{r.name}</span>
                          <span className="poy-watch-team"><TeamChip team={r.team} />{r.team}</span>
                          <span className="poy-watch-score">
                            pGIS {r.pGIS.toFixed(1)} · {scoreLbl} {r[scoreKey].toFixed(2)}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {awards.positionAwards.length > 0 && (
                  <div className="poy-awards">
                    <div className="poy-awards-label">Position Awards</div>
                    <div className="poy-awards-grid">
                      {awards.positionAwards.map(a => {
                        const r  = a.pick;
                        const pc = posColor(r.position);
                        return (
                          <div key={a.slot} className="poy-award-card" style={{ borderTop: `3px solid ${pc}` }}>
                            <div className="poy-award-slot" style={{ color: pc }}>Best {a.label}</div>
                            <div className="poy-award-name">{r.name}</div>
                            <div className="poy-award-team"><TeamChip team={r.team} />{r.team}</div>
                            <div className="poy-award-stats">
                              <span style={{ color: 'var(--pgis)' }}>pGIS {r.pGIS.toFixed(1)}</span>
                              <span style={{ color: 'var(--muted)' }}> · {scoreLbl.toLowerCase().slice(0, 2)} {r[scoreKey].toFixed(2)}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {awards.firstTeam.length === 7 && (
              <div className="aa-panel">
                <div className="aa-panel-title">
                  {aaTitle}
                  <span className="aa-panel-sub">{aaSub}</span>
                </div>

                {[
                  { label: 'First Team',  team: awards.firstTeam,  rank: 1 },
                  { label: 'Second Team', team: awards.secondTeam, rank: 2 },
                ].filter(t => t.team.length === 7).map(({ label, team, rank }) => (
                  <div key={rank} className={`aa-team-block aa-team-${rank}`}>
                    <div className="aa-team-label">{label}</div>
                    <div className="aa-grid">
                      {team.map((entry, i) => {
                        const r  = entry.pick;
                        const pc = posColor(r.position);
                        return (
                          <div key={i} className="aa-card" style={{ borderTop: `3px solid ${pc}` }}>
                            <div className="aa-slot" style={{ color: pc }}>{entry.slot}</div>
                            <div className="aa-name">{r.name}</div>
                            <div className="aa-team"><TeamChip team={r.team} />{r.team}</div>
                            <div className="aa-stats">
                              <span className="aa-pgis" style={{ color: 'var(--pgis)' }}>pGIS {r.pGIS.toFixed(1)}</span>
                              <span className="aa-gisplus" style={{ color: 'var(--gisplus)' }}>{r.gisPlus.toFixed(2)} GIS+/S</span>
                              <span className="aa-t50" style={{ color: 'var(--muted)' }}>
                                {qualPGisLbl} {Number.isFinite(qualStats(r)?.pGIS) ? qualStats(r).pGIS.toFixed(1) : '—'}
                                <span style={{ opacity: 0.65 }}> · {qualStats(r)?.games || 0}G</span>
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        );
      })()}

      {index && visible.length > 0 && (
        <div className="pb-table-wrap" style={{ maxWidth: '1200px', margin: '0 auto' }}>
          <table className="pb-season-table" style={{ width: '100%', fontFamily: "'JetBrains Mono',monospace", fontSize: '0.72rem' }}>
            <thead>
              <tr style={{ color: 'var(--muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                <th style={{ textAlign: 'right' }} title={COL_TIPS['#']}>#</th>
                <th className="text-left" title={COL_TIPS.Player}>Player</th>
                <th className="text-left" title={COL_TIPS.Team}>Team</th>
                <th className="text-left" title={COL_TIPS.Pos}>Pos</th>
                <th style={{ textAlign: 'right' }} title={COL_TIPS.Yr}>Yr</th>
                <th style={{ textAlign: 'right' }} title={COL_TIPS.G}>G</th>
                <th style={{ textAlign: 'right' }} title={COL_TIPS.S}>S</th>
                <th style={{ textAlign: 'right' }} title={COL_TIPS['GIS/S']}>GIS/S</th>
                <th style={{ textAlign: 'right' }} title={COL_TIPS['GIS+/S']}>GIS+/S</th>
                <th style={{ textAlign: 'right' }} title={COL_TIPS.pGIS}>pGIS</th>
                <th style={{ textAlign: 'right' }} title={COL_TIPS['REC%']}>REC%</th>
                <th style={{ textAlign: 'right' }} title={COL_TIPS['SRV+']}>SRV+</th>
                <th style={{ textAlign: 'right' }} title={COL_TIPS['SET HIT%']}>SET HIT%</th>
                <th style={{ textAlign: 'right' }} title={COL_TIPS['BLK+']}>BLK+</th>
                <th style={{ textAlign: 'right', opacity: 0.6 }} title={COL_TIPS['T50 G']}>T50 G</th>
                <th style={{ textAlign: 'right', opacity: 0.6 }} title={COL_TIPS['T50 GIS+/S']}>T50 GIS+/S</th>
                <th style={{ textAlign: 'right', opacity: 0.6 }} title={COL_TIPS['T50 pGIS']}>T50 pGIS</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((r, i) => (
                <tr key={r.playerKey + '_' + r.year}>
                  <td style={{ textAlign: 'right', color: 'var(--muted)' }}>{i + 1}</td>
                  <td className="pb-name" style={{ color: posColor(r.position) }}>{r.name}</td>
                  <td className="pb-team"><TeamChip team={r.team} />{r.team}</td>
                  <td>{r.position}</td>
                  <td style={{ textAlign: 'right' }}>{r.year}</td>
                  <td style={{ textAlign: 'right' }}>{r.games}</td>
                  <td style={{ textAlign: 'right' }}>{r.sets}</td>
                  <td style={{ textAlign: 'right' }}>{fmt(r.gis)}</td>
                  <td style={{ textAlign: 'right', color: 'var(--gisplus)' }}>{fmt(r.gisPlus)}</td>
                  <PGISCell v={r.pGIS} />
                  <RecLeaderCell rq={r.recQuality} />
                  <SrvLeaderCell sq={r.srvQuality} />
                  <SetHitLeaderCell sq={r.setQuality} />
                  <BlkLeaderCell value={r.blockEffPerSet} sets={r.sets} />
                  <td style={{ textAlign: 'right', opacity: 0.7 }}>{r.t50 ? r.t50.games : '—'}</td>
                  <td style={{ textAlign: 'right', opacity: 0.7, color: 'var(--gisplus)' }}>{r.t50 ? fmt(r.t50.gisPlus) : '—'}</td>
                  <td style={{ textAlign: 'right', opacity: 0.7 }}>
                    {r.t50 && Number.isFinite(r.t50.pGIS) ? fmt(r.t50.pGIS, 1) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {index && visible.length === 0 && !buildingIndex && (
        <div className="gb-empty">
          No players match the current filters.
        </div>
      )}
      </main>
    </>
  );
}
