// ─── Constants ────────────────────────────────────────────────────────────────
export const PROXY_BASE = 'https://volleyball-gis-proxy.gordonno24.workers.dev';

export const POS_W = {
  kills: 1.00, service_aces: 1.20, block_solos: 1.10,
  assists: 0.28, block_assists: 0.50, digs: 0.35,
  // Pass-receive credit. ~14-20 reception attempts per match for a
  // libero × 0.10 ≈ 1.5-2.0 raw — comparable to mid-volume digs but
  // smaller than attack/serving payoffs.
  reception_attempts: 0.10,
};
export const ERR_W = {
  errors: 0.55, service_errors: 0.35, reception_errors: 0.30,
  ball_handling_errors: 0.45, blocking_errors: 0.30,
};
export const ERR_FLOOR = 0.55;
export const ERR_DAMP  = 1.20;
export const GIS_SCALE = 1.25;
// Weight of the direct error subtraction. errPen already dampens the
// positive-volume side, but with vol=0 that dampening is a no-op — a
// player with 0 aces and 8 serve errors would score the same 0 as a
// player who never served. This constant pushes pure-error contributions
// into honest negative territory. Kept modest (0.5) so high-volume
// players with a few errors don't get double-punished vs the old formula.
export const DIRECT_ERR_WEIGHT = 0.5;

// Per-category decomposition shown in the player inspector. Categories
// must partition POS_W and ERR_W: every weight that appears in the
// player-level POS_W/ERR_W lives in exactly one category, so the sum
// of category contributions equals the player's full GIS.
//
// "Receiving" was previously folded into "Defense" via reception_errors
// only — players got penalized for shanks but never credited for clean
// passes. Splitting it out exposes the contribution explicitly.
export const CATEGORIES = [
  { key: 'attack',    label: 'Attack',    pos: { kills: 1.00 },                            err: { errors: 0.55 } },
  { key: 'blocking',  label: 'Blocking',  pos: { block_solos: 1.10, block_assists: 0.50 }, err: { blocking_errors: 0.30 } },
  { key: 'defense',   label: 'Defense',   pos: { digs: 0.35 },                             err: {} },
  { key: 'receiving', label: 'Receiving', pos: { reception_attempts: 0.10 },               err: { reception_errors: 0.30 } },
  { key: 'serving',   label: 'Serving',   pos: { service_aces: 1.20 },                     err: { service_errors: 0.35 } },
  { key: 'setting',   label: 'Setting',   pos: { assists: 0.28 },                          err: { ball_handling_errors: 0.45 } },
];

export function computeCategoryGIS(p, ns, avgLev, oppMod) {
  return CATEGORIES.map(({ key, label, pos, err }) => {
    const raw    = Object.entries(pos).reduce((s, [k, w]) => s + (p[k] || 0) * w, 0);
    const errSum = Object.entries(err).reduce((s, [k, w]) => s + (p[k] || 0) * w, 0);
    const errPen = Math.max(ERR_FLOOR, Math.min(1.0, 1.0 - (errSum / (raw + 1)) * ERR_DAMP));
    const vol    = raw / ns;
    // Positive contribution: dampened positive volume (existing errPen mechanic).
    // Negative contribution: direct per-set error cost — necessary so
    // pure-error categories (0 aces, N errors) go negative instead of
    // clamping at 0. See DIRECT_ERR_WEIGHT comment.
    const posPart = vol * errPen;
    const negPart = (errSum / ns) * DIRECT_ERR_WEIGHT;
    const gisNeutral = (posPart - negPart) * GIS_SCALE;
    const gis        = gisNeutral * avgLev;
    // Opponent modifier flips sign for negative gis: being bad against
    // a WEAK team is worse than being bad against a STRONG team (against
    // elites, struggle is expected). Symmetric flip around 1.0.
    const effOpp = gis >= 0 ? oppMod : (2 - oppMod);
    return { key, label, gis, gisPlus: gis * effOpp, gisNeutral };
  });
}
// Linear percentile → pGIS mapping. Keeps the 0-10 scale intuitive for the
// reader: "median D1 starter for their position = 5/10". Higher exponents
// back-load the scale so elites dominate but squish the middle.
export const PGIS_K    = 1.0;

// Column-header tooltip strings, shared across all leaderboard tables
// (SeasonLookup, TeamLookup, PlayerLookup) so descriptions stay consistent.
// Applied via `title=""` on <th> elements — native browser tooltip on hover.
export const COL_TIPS = {
  '#':         'Rank in the current filtered/sorted list',
  Yr:          'Season year (e.g. 2026 = 2026-2027 season)',
  G:           'Games (matches) played',
  S:           'Total sets played',
  K:           'Kills — attacks that terminate the rally in favor of the attacking team',
  A:           'Assists — passes that lead directly to a teammate’s kill',
  D:           'Digs — successful defensive contacts on an opponent attack',
  B:           'Total blocks (solos + assists) — front-row contacts that stuff or deflect an attack',
  SA:          'Service aces — serves that terminate the rally directly for a point',
  'GIS/S':     'GIS per set — raw volume-weighted contribution rate. Sums per-category positives minus errors, divided by sets played',
  'GIS+/S':    'GIS+ per set — same as GIS/S but adjusted by opponent RPI strength (harder opponents scale up, weaker scale down)',
  pGIS:        'Positional pGIS — 0-10 score placing this player’s GIS+/S in the percentile distribution of D1 players at the same position group',
  'REC%':      'Reception quality — % of passes that led to a setter-on-2nd + kill-on-3rd sequence. Requires ≥50 receptions to qualify; unqualified values show dimmed with *',
  'SRV+':      'Effective serve % — ace + serves where we scored within 3 touches of the reception. Requires ≥100 serves to qualify; unqualified values show dimmed with *',
  'SET HIT%':  'Hitting % off this setter — (kills − errors) / attempts on attacks that followed this player’s sets. A measure of how effective the hitters they set up actually were. Requires ≥200 sets to qualify; unqualified values show dimmed with *',
  'BLK+':      'Net blocks per set — (solos + 0.5 × assists − errors) / sets. Requires ≥50 sets to qualify; unqualified values show dimmed with *',
  'DIG+':      'Dig transition-kill rate — % of digs that led to a kill by us within the next two touches (direct-attack kill on 2nd touch OR setter-on-2nd + kill on 3rd). Requires ≥50 digs to qualify; unqualified values show dimmed with *',
  'DIG%':      'Dig offensive-opportunity rate — % of digs that at least kept us in attacking shape (great + good). Requires ≥50 digs to qualify; unqualified values show dimmed with *',
  'T50 G':     'Games played against RPI Top-50 opponents (opponent quality proxy)',
  'T50 GIS/S': 'GIS per set — restricted to games vs RPI Top-50 opponents. Isolates how the player performs against elite competition',
  'T50 GIS+/S':'GIS+ per set — restricted to games vs RPI Top-50 opponents. Same as GIS+/S but only over the quality-schedule subset',
  'T50 pGIS':  'Positional pGIS — computed only from the player’s Top-50-opponent games',
  Pos:         'Player position group. Rankings shown after (e.g. #12/437 nat, #4/220 P4, #1/18 Big Ten) compare within position across the noted cohort',
  Player:      'Player name (click for full detail)',
  Team:        'Player’s team for the row’s season',
};

export const POS_GROUP_MAP = {
  S: 'S',
  OH: 'OH', RS: 'OH', OPP: 'OH', OP: 'OH', O: 'OH',
  OPPOSITE: 'OH', OPPO: 'OH', OUTSIDE: 'OH', OS: 'OH',
  MB: 'MB', MH: 'MB',
  L: 'L', DS: 'L', LB: 'L',
};

// Color by position. Opposite/right-side variants all share orange;
// libero and defensive-specialist share yellow (defensive back-row).
export const POS_COLORS = {
  OH: '#38bdf8', MH: '#a78bfa', MB: '#a78bfa',
  RS: '#fb923c', OPP: '#fb923c', OP: '#fb923c', O: '#fb923c',
  OPPOSITE: '#fb923c', OPPO: '#fb923c', OUTSIDE: '#fb923c', OS: '#fb923c',
  S: '#4ade80',
  L: '#facc15', DS: '#facc15', LB: '#facc15',
};

// Darker (tailwind-700-ish) partner for each POS_COLORS hue, used as the
// text color on a tint-of-self background so pills meet WCAG AA contrast.
// The lighter hues above still identify the position by eye; the darker
// text is what you actually read in a screenshot.
export const POS_COLORS_DARK = {
  OH: '#0369a1', MH: '#6d28d9', MB: '#6d28d9',
  RS: '#c2410c', OPP: '#c2410c', OP: '#c2410c', O: '#c2410c',
  OPPOSITE: '#c2410c', OPPO: '#c2410c', OUTSIDE: '#c2410c', OS: '#c2410c',
  S: '#15803d',
  L: '#a16207', DS: '#a16207', LB: '#a16207',
};

export const POS_COLORS_SB = POS_COLORS;

// ─── Helpers ──────────────────────────────────────────────────────────────────
export function posGroup(position) {
  return POS_GROUP_MAP[position?.toUpperCase()?.split('/')[0]?.trim()] || null;
}

/**
 * Infer a player's position from their per-game stat rates.
 * Pass either single-game raw stats OR season totals divided by games played.
 * Returns 'S' | 'OH' | 'MB' | 'L' | null
 */
export function inferPosition({ kills=0, assists=0, digs=0, block_solos=0, block_assists=0 }) {
  const total = kills + assists + digs + block_solos + block_assists;
  if (total === 0) return null;
  const bTotal = block_solos + block_assists;
  // Setter: assists dominate kills by a wide margin
  if (assists > 8 && assists > kills * 3) return 'S';
  // Libero/DS: digs dominate, minimal kills/blocks
  if (digs > 4 && kills < 3 && bTotal < 1) return 'L';
  // Middle: blocks are a significant fraction of attack contribution
  if (bTotal >= 2 && kills >= 2 && bTotal / (kills + bTotal) >= 0.30) return 'MB';
  // Default: outside/right-side hitter
  if (kills > 0 || digs > 0 || assists > 0) return 'OH';
  return null;
}

export function posColor(p) {
  // Normalize "OH/RS", "DS/L", lowercase, whitespace — take first token.
  const key = p?.toUpperCase()?.split('/')[0]?.trim();
  return POS_COLORS[key] || '#94a3b8';
}

export function posColorDark(p) {
  const key = p?.toUpperCase()?.split('/')[0]?.trim();
  return POS_COLORS_DARK[key] || '#475569';
}

export function gisTier(g) {
  if (g >= 10)  return ['ELITE',   '#f43f5e'];
  if (g >= 7)   return ['IMPACT',  '#fb923c'];
  if (g >= 4.5) return ['SOLID',   '#4ade80'];
  if (g >= 2.5) return ['PRESENT', '#38bdf8'];
  return              ['LIMITED', '#64748b'];
}

export function pgisLabel(v) {
  if (v === null)  return ['N/A',    'low'];
  if (v >= 9.5)    return ['ELITE',  'elite'];
  if (v >= 8.5)    return ['IMPACT', 'strong'];
  if (v >= 7.5)    return ['SOLID',  'avg'];
  if (v >= 6.0)    return ['GOOD',   'avg'];
  if (v >= 4.0)    return ['AVG',    'below'];
  if (v >= 2.0)    return ['BELOW',  'below'];
  return                  ['LTD',    'low'];
}

// Title-case a player name, preserving hyphens, apostrophes, and whitespace.
// Older CSVs (especially 2022) store names all-lowercase; this fixes them
// at display time without mutating the underlying files.
export function canonicalName(raw) {
  if (!raw) return '';
  return raw.split(/(\s+|-|')/).map(part => {
    if (!part || part === ' ' || part === '-' || part === "'") return part;
    if (/\s+/.test(part)) return part;
    return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
  }).join('');
}

export function normaliseTeamName(name) {
  if (!name) return '';
  return name.toLowerCase()
    .replace(/\b(university|college|state|the)\b/g, '')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

export function seasonFromGameId(gameId) {
  const id = parseInt(gameId);
  // Thresholds are the lowest observed contest IDs for each fall season.
  // Keep in sync as new years are added — a missing bucket silently
  // routes current-year games to the previous year's RPI table, which
  // scrambles opponent ranks and modifiers across the whole game report.
  if (id >= 6583616) return '2026';
  if (id >= 6479114) return '2025';
  if (id >= 6326102) return '2024';
  if (id >= 6173797) return '2023';
  return '2022';
}

// ─── RPI modifier ─────────────────────────────────────────────────────────────
// Piecewise-linear over RPI rank, designed to widen the gap between
// power-conference and mid-major production:
//   rank   1 → 1.05  (+5% bonus, top of the heap)
//   rank  25 → 1.00  (kneepoint — no bonus, no penalty)
//   rank 100 → 0.75
//   rank 200 → 0.50
//   rank 350 → 0.40  (effective floor)
//   non-D1   → 0.50  (treated as worse than the worst D1 team in volume,
//                     so non-D1 tune-ups don't pad mid-major totals)
// `totalTeams` is preserved as the third anchor only when it differs from
// the canonical 350-ish; the curve still bottoms at 0.40.
export function rankToModifier(rank, totalTeams) {
  // Non-D1 (no rank): treat as a known-weak opponent, not as neutral.
  if (!rank) return 0.50;
  if (rank <= 1)   return 1.05;
  if (rank <= 25)  return 1.05 + (rank -   1) * (1.00 - 1.05) / (25  -   1);  // 1.05 → 1.00
  if (rank <= 100) return 1.00 + (rank -  25) * (0.75 - 1.00) / (100 -  25);  // 1.00 → 0.75
  if (rank <= 200) return 0.75 + (rank - 100) * (0.50 - 0.75) / (200 - 100);  // 0.75 → 0.50
  // Tail: linear from 200 → totalTeams (or 350 fallback), bottoming at 0.40.
  const tail = Math.max(totalTeams || 350, 201);
  return Math.max(0.40, 0.50 + (rank - 200) * (0.40 - 0.50) / (tail - 200));
}

// Schools whose RPI key is a nickname/abbreviation not derivable from either official name.
// Key: lowercase full name with "university"/"college"/"the" stripped.
// Value: the stored RPI key.
const TEAM_RPI_ALIASES = {
  'pennsylvania state':  'penn state',   // "Penn St." / "Pennsylvania State University"
  'north carolina state':'nc state',     // "NC State" / "North Carolina State University"
  'appalachian state':   'app state',    // "App State" / "Appalachian State University"
};

// findRPIValue accepts both the full official name (nameFull) and the short display name
// (nameShort / teamName) so it can try both when matching against stored RPI keys.
// Alias map catches schools whose RPI key is a nickname before any pass that could
// accidentally match a wrong key (e.g. "North Carolina State Univ." → "north carolina").
export function findRPIValue(teamNameFull, teamNameShort, gameId, RPI_BY_YEAR, seasonOverride) {
  if (!RPI_BY_YEAR) return null;
  const season = seasonOverride || seasonFromGameId(gameId);
  const raw    = RPI_BY_YEAR[season] || RPI_BY_YEAR['2025'] || {};

  // Deduplicate — caller may pass the same string for both if only one is available.
  const names = [...new Set([teamNameFull, teamNameShort].filter(Boolean))];
  if (!names.length) return null;

  // Pre-pass: alias check — strips institutional suffixes but NOT "state", then looks up
  // in the alias map.  Catches Penn State, NC State, App State before any pass that would
  // accidentally match the wrong key (e.g. "North Carolina State Univ." → "north carolina").
  for (const n of names) {
    const stripped = n.toLowerCase()
      .replace(/\b(university|college|the)\b/g, '')
      .replace(/[^a-z\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const aliasKey = TEAM_RPI_ALIASES[stripped];
    if (aliasKey && raw[aliasKey] !== undefined) return raw[aliasKey];
  }

  // Pass 1: exact slug match (strips only punctuation/spaces, not words).
  // Handles abbreviated nameShort like "NC State" → slug "ncstate" = slug of stored "nc state",
  // and standard names like "Colorado State University" → slug matches stored key.
  // Tries all candidate names — catches abbreviation schools (LSU, UCF, SMU, etc.) whose
  // nameShort IS the stored key.
  const slug = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const n of names) {
    const inputSlug = slug(n);
    for (const [k, v] of Object.entries(raw)) {
      if (slug(k) === inputSlug) return v;
    }
  }

  // Pass 2: every word in a stored RPI key must appear as a whole word in the input;
  // longest matching stored key wins across all candidate names.
  // "Colorado State University" → "colorado state" (15) beats "colorado" (8) → correct.
  // "University of Colorado Boulder" → "colorado state" needs "state" (absent) → only
  //   "colorado" matches → correct.
  // "The Ohio State University" → "ohio state" (10) beats "ohio" (4) if both present → correct.
  let best = null, bestLen = 0;
  for (const n of names) {
    const inputWords = new Set(
      n.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean)
    );
    for (const [k, v] of Object.entries(raw)) {
      const kWords = k.toLowerCase().split(/\s+/).filter(Boolean);
      if (kWords.length > 0 && kWords.every(w => inputWords.has(w))) {
        if (k.length > bestLen) { best = v; bestLen = k.length; }
      }
    }
  }
  if (best !== null) return best;

  // Pass 3: 5-char prefix fallback (last resort)
  for (const n of names) {
    const norm = normaliseTeamName(n);
    if (norm.length >= 5) {
      for (const [stored, val] of Object.entries(raw)) {
        const sn = normaliseTeamName(stored);
        if (sn.length >= 5 && sn.slice(0, 5) === norm.slice(0, 5)) return val;
      }
    }
  }
  return null;
}

export function rpiToRank(rpiVal, season, RPI_BY_YEAR) {
  if (!rpiVal || !RPI_BY_YEAR) return null;
  const table  = RPI_BY_YEAR[season] || RPI_BY_YEAR['2025'] || {};
  const sorted = Object.values(table).sort((a, b) => b - a);
  const idx    = sorted.findIndex(v => v <= rpiVal);
  return idx >= 0 ? idx + 1 : null;
}

// ─── pGIS ─────────────────────────────────────────────────────────────────────
export function computePGIS(gisRaw, position, nSets, PGIS_TABLES) {
  // Only reject truly missing input — null/undefined/NaN. A negative or
  // zero gisRaw is a legitimate below-percentile performance and should
  // get a real (near-zero) percentile, not null. Returning null for
  // negatives used to silently pull a player's season pGIS to 0 for
  // every bad game (which then averaged with other 0s produced a "0.00"
  // display that looked like a missing-data flag), even though she had
  // measurable — just poor — production.
  if (gisRaw == null || Number.isNaN(gisRaw)) return null;
  const grp  = posGroup(position);
  if (!grp) return null;
  const key  = String(Math.min(Math.max(nSets, 3), 5));
  const cell = PGIS_TABLES?.[grp]?.[key];
  if (!cell) return null;

  const p   = cell.p;
  const n   = p.length;
  const raw = Math.round(gisRaw * 100);
  let lo = 0, hi = n;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (p[mid] <= raw) lo = mid + 1; else hi = mid; }

  const pct = lo / n;
  return Math.min(10.0, 10 * Math.pow(pct, PGIS_K));
}

// Compute pGIS from a raw archive record (seasonal stat totals).
// Uses neutral GIS × historical opponent-modifier ratio to match the pgis_tables baseline.
export function computeArchivePGIS(rec, PGIS_TABLES) {
  if (!rec?.sets || rec.sets <= 0) return null;
  const raw    = Object.entries(POS_W).reduce((s, [k, w]) => s + (rec[k] || 0) * w, 0);
  const errSum = Object.entries(ERR_W).reduce((s, [k, w]) => s + (rec[k] || 0) * w, 0);
  const errPen = Math.max(ERR_FLOOR, Math.min(1.0, 1.0 - (errSum / (raw + 1)) * ERR_DAMP));
  // Mirror the computeCategoryGIS formula: positive dampened volume
  // MINUS a direct per-set error cost, so pure-error careers register
  // as negative rather than zero.
  const posPart = (raw / rec.sets) * errPen;
  const negPart = (errSum / rec.sets) * DIRECT_ERR_WEIGHT;
  const gisNeutral = (posPart - negPart) * GIS_SCALE;
  const oppModRatio   = (rec.gis_per_set > 0 && rec.gis_plus_per_set != null)
    ? Math.max(0.5, Math.min(1.5, rec.gis_plus_per_set / rec.gis_per_set))
    : 1.0;
  // Negative-value flip: bad archive vs weak opp modifier scales worse.
  const effOpp = gisNeutral >= 0 ? oppModRatio : (2 - oppModRatio);
  const gisNeutralPlus = gisNeutral * effOpp;
  const sc = Math.min(5, Math.max(3, Math.round(rec.sets / (rec.games || 1))));
  return computePGIS(gisNeutralPlus, rec.pos, sc, PGIS_TABLES);
}

// ─── Leverage ─────────────────────────────────────────────────────────────────
export function matchLev(nSets, setScores) {
  if (nSets === 5) return 1.40;
  if (nSets === 4) return 1.20;
  if (!setScores.length) return 1.00;
  const avg = setScores.reduce((s, [a, b]) => s + Math.abs(a - b), 0) / setScores.length;
  return avg >= 8 ? 1.00 : 1.10;
}

export function setWinProb(s, r, is5) {
  const win = is5 ? 15 : 25;
  let p = 0.50 + (s - r) * 0.045;
  const sRem = Math.max(win - s, 0), rRem = Math.max(win - r, 0);
  if (sRem <= 3 && s > r) p += 0.08 * (4 - sRem);
  if (rRem <= 3 && r > s) p -= 0.08 * (4 - rRem);
  if (s >= win - 1 && r >= win - 1) p = 0.50 + (s - r) * 0.06;
  return Math.max(0.05, Math.min(0.95, p));
}

export function buildLevMap(pbp, ml) {
  const map = {};
  for (const setData of (pbp.sets || [])) {
    const n = setData.setNumber || 1;
    const is5 = n === 5;
    let ph = 0, pa = 0;
    for (const play of (setData.plays || [])) {
      const hA = play.home_score ?? ph, aA = play.away_score ?? pa;
      const swing = Math.abs(setWinProb(hA, aA, is5) - setWinProb(ph, pa, is5));
      const lw = ml * (1.0 + Math.min(swing / 0.05, 1.5) * 0.4);
      (map[play.player || 'Unknown'] = map[play.player || 'Unknown'] || []).push(lw);
      ph = hA; pa = aA;
    }
  }
  return map;
}

// ─── Core compute ─────────────────────────────────────────────────────────────
export function computeGIS(bs, ss, pbp, gameId, RPI_BY_YEAR, PGIS_TABLES) {
  const periods   = (ss && ss.periods) || [];
  const setScores = periods.map(p => [Math.max(p.homeScore, p.awayScore), Math.min(p.homeScore, p.awayScore)]);
  const nSets     = periods.length;
  const ml        = matchLev(nSets, setScores);
  const levMap    = pbp ? buildLevMap(pbp, ml) : {};

  const homeTeam = (bs.teams || []).find(t => t.homeAway === 'home') || {};
  const awayTeam = (bs.teams || []).find(t => t.homeAway === 'away') || {};

  const season       = seasonFromGameId(gameId);
  const rpiTable     = RPI_BY_YEAR?.[season] || RPI_BY_YEAR?.['2025'] || {};
  const totalTeams   = Object.keys(rpiTable).length;

  const homeOppRpiVal = findRPIValue(awayTeam.teamNameFull, awayTeam.teamName, gameId, RPI_BY_YEAR);
  const awayOppRpiVal = findRPIValue(homeTeam.teamNameFull, homeTeam.teamName, gameId, RPI_BY_YEAR);
  const homeOppRank   = rpiToRank(homeOppRpiVal, season, RPI_BY_YEAR);
  const awayOppRank   = rpiToRank(awayOppRpiVal, season, RPI_BY_YEAR);
  const homeOppMod    = rankToModifier(homeOppRank, totalTeams);
  const awayOppMod    = rankToModifier(awayOppRank, totalTeams);

  const players = [];
  for (const team of (bs.teams || [])) {
    const isHome  = team.homeAway === 'home';
    const oppMod  = isHome ? homeOppMod : awayOppMod;
    const oppRank = isHome ? homeOppRank : awayOppRank;

    for (const p of (team.players || [])) {
      // Use match-level nSets as the authoritative denominator.
      // The NCAA API's per-player gamesPlayed field returns sets needed to win
      // the match (e.g. 3 in a 5-set game) rather than total sets played.
      const ns = nSets || p.sets || 0;
      if (ns === 0) continue;

      const raw        = Object.entries(POS_W).reduce((s, [k, w]) => s + (p[k] || 0) * w, 0);
      const err        = Object.entries(ERR_W).reduce((s, [k, w]) => s + (p[k] || 0) * w, 0);
      const errPen     = Math.max(ERR_FLOOR, Math.min(1.0, 1.0 - (err / (raw + 1)) * ERR_DAMP));
      const vol        = raw / ns;
      const plays      = levMap[p.name] || [];
      const avgLev     = plays.length ? plays.reduce((a, b) => a + b, 0) / plays.length : ml;
      // Define player-level gis as the sum of category contributions so
      // the inspector's "Breakdown by Category" rows tautologically add
      // up to the headline. Per-category errPen replaces the global one.
      const cats           = computeCategoryGIS(p, ns, avgLev, oppMod);
      const gis            = cats.reduce((s, c) => s + c.gis,        0);
      const gisPlus        = cats.reduce((s, c) => s + c.gisPlus,    0);
      const gisNeutral     = cats.reduce((s, c) => s + c.gisNeutral, 0);
      // Same negative-value flip logic as computeCategoryGIS — a bad
      // no-leverage game vs a weak team is worse than the same vs a
      // strong team.
      const gisNeutralPlus = gisNeutral * (gisNeutral >= 0 ? oppMod : (2 - oppMod));
      // pGIS baselines in pgis_tables.json are built from the full
      // GIS_Plus column (opp-adjusted AND leverage-baked), so the
      // lookup must use the same value for the percentile to match.
      const pGIS           = computePGIS(gisPlus, p.position, nSets, PGIS_TABLES);

      players.push({
        ...p, team: team.teamName, side: team.homeAway,
        ns, vol, errPen, avgLev, levPlays: plays.length, hasPbp: !!pbp,
        gisNeutral, gisNeutralPlus, gis, gisPlus, oppMod, oppRank, pGIS,
      });
    }
  }

  const hW = ss ? (ss.finalHomeScore || 0) : 0;
  const aW = ss ? (ss.finalAwayScore || 0) : 0;
  const scoresUnknown = !!(ss?.scoresUnknown);
  return {
    players, ml, nSets, setScores, periods,
    homeTeam:     homeTeam.teamName     || 'Home',
    awayTeam:     awayTeam.teamName     || 'Away',
    homeTeamFull: homeTeam.teamNameFull || homeTeam.teamName || 'Home',
    awayTeamFull: awayTeam.teamNameFull || awayTeam.teamName || 'Away',
    result: scoresUnknown
      ? `${homeTeam.teamName || 'Home'} vs ${awayTeam.teamName || 'Away'}`
      : `${homeTeam.teamName || 'Home'} ${hW} – ${aW} ${awayTeam.teamName || 'Away'}`,
    hW, aW, scoresUnknown,
    homeOppRank, awayOppRank, homeOppMod, awayOppMod,
    hasRPI: !!(homeOppRank || awayOppRank),
    gameDate: null, gameLocation: null,
  };
}

// ─── Normalise NCAA API responses ─────────────────────────────────────────────
export function normalisePlayer(p) {
  const n = s => parseInt(s || 0) || 0;
  const f = s => parseFloat(s || 0) || 0;
  const rawName = (p.firstName && p.lastName)
    ? `${p.firstName} ${p.lastName}`
    : (p.name || p.playerName || p.fullName || 'Unknown');
  // Normalise casing — the 2022 API returns all-lowercase first/last names
  const name = rawName.split(/(\s+|-|')/).map(part => {
    if (!part || part === ' ' || part === '-' || part === "'") return part;
    return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
  }).join('');
  const rawPos = (p.position || p.pos || '').toUpperCase().trim();
  const apiPos = rawPos.includes('/') ? rawPos.split('/')[0] : rawPos;

  const kills                = n(p.kills || p.k);
  const assists              = n(p.assists || p.a);
  const digs                 = n(p.digs || p.d);
  const block_solos          = n(p.blockSolos || p.block_solos || p.bs);
  const block_assists        = n(p.blockAssists || p.block_assists || p.ba);

  // If the API gave no recognised position, infer it from the stats
  const position = posGroup(apiPos)
    ? apiPos
    : (inferPosition({ kills, assists, digs, block_solos, block_assists }) ?? '?');

  return {
    name, number: p.number || p.jersey || '', position,
    sets:                 n(p.gamesPlayed || p.sets || p.s || p.gp),
    kills, assists, digs, block_solos, block_assists,
    errors:               n(p.attackErrors || p.errors || p.e),
    total_attacks:        n(p.attackAttempts || p.total_attacks || p.ta),
    hit_pct:              f(p.hittingPercentage || p.hit_pct || p.pct),
    service_aces:         n(p.serviceAces || p.service_aces || p.sa),
    service_errors:       n(p.serviceErrors || p.service_errors || p.se),
    reception_errors:     n(p.receptionErrors || p.reception_errors || p.re),
    ball_handling_errors: n(p.ballHandlingErrors || p.ball_handling_errors || p.bhe),
    blocking_errors:      n(p.blockingErrors || p.blocking_errors || p.be),
    points:               f(p.points || p.pts),
  };
}

export function normaliseBoxscore(raw) {
  if (!raw) return null;

  // raw.teams has isHome + name info; raw.teamBoxscore has playerStats
  const teamInfoMap = {};
  for (const t of (raw.teams || [])) {
    teamInfoMap[String(t.teamId)] = t;
  }

  const teams = (raw.teamBoxscore || []).map(tb => {
    const tId      = String(tb.teamId || '');
    const teamInfo = teamInfoMap[tId] || tb.team || tb;
    const isHome   = teamInfo.isHome ?? (tb.homeAway === 'home' || tb.home_away === 'home');
    const players  = (tb.playerStats || tb.players || tb.playerBoxscore || []).map(normalisePlayer);
    return {
      teamName:     teamInfo.nameShort || teamInfo.nameFull || teamInfo.teamName || teamInfo.name || tb.teamName || 'Unknown',
      teamNameFull: teamInfo.nameFull  || teamInfo.nameShort || teamInfo.teamName || teamInfo.name || tb.teamName || 'Unknown',
      teamId:   tId,
      homeAway: isHome ? 'home' : 'away',
      players,
    };
  });

  // Fallback: if no teamBoxscore, build shell entries from raw.teams
  if (!teams.length) {
    return {
      teams: (raw.teams || []).map(t => ({
        teamName:     t.nameShort || t.nameFull || t.teamName || 'Unknown',
        teamNameFull: t.nameFull  || t.nameShort || t.teamName || 'Unknown',
        teamId:   String(t.teamId || ''),
        homeAway: t.isHome ? 'home' : 'away',
        players:  [],
      })),
    };
  }

  return { teams };
}

export function scoringSumFromPbp(pbp) {
  if (!pbp?.periods) return null;
  const periods = [];
  for (const period of pbp.periods) {
    let lastHome = null, lastAway = null;
    for (const entry of (period.playbyplayStats || []))
      for (const play of (entry.plays || []))
        if (play.homeScore !== null && play.visitorScore !== null)
          { lastHome = play.homeScore; lastAway = play.visitorScore; }
    if (lastHome !== null)
      periods.push({
        periodNumber: period.periodNumber,
        homeScore: lastHome, awayScore: lastAway,
        winner: lastHome > lastAway ? 'home' : 'away',
      });
  }
  if (!periods.length) return null;
  return {
    periods,
    finalHomeScore: periods.filter(p => p.winner === 'home').length,
    finalAwayScore: periods.filter(p => p.winner === 'away').length,
  };
}

export function scoringSumFromBoxscore(raw) {
  if (!raw) return null;
  const linescore = raw.linescore || raw.linescores || raw.scores;
  if (linescore?.periods?.length > 0) {
    const periods = linescore.periods.map((p, i) => {
      const home = parseInt(p.homeScore || p.home || 0);
      const away = parseInt(p.awayScore || p.visitor || p.away || 0);
      return { periodNumber: i + 1, homeScore: home, awayScore: away,
               winner: home > away ? 'home' : 'away' };
    }).filter(p => p.homeScore > 0 || p.awayScore > 0);
    if (periods.length > 0) {
      return {
        periods,
        finalHomeScore: periods.filter(p => p.winner === 'home').length,
        finalAwayScore: periods.filter(p => p.winner === 'away').length,
      };
    }
  }
  for (const tb of (raw.teamBoxscore || [])) {
    const ts      = tb.teamStats || {};
    const setsArr = ts.sets;
    if (Array.isArray(setsArr) && setsArr.length >= 3) {
      const nSets = setsArr.length;
      const periods = Array.from({ length: nSets }, (_, i) => ({
        periodNumber: i + 1, homeScore: 0, awayScore: 0, winner: 'unknown',
      }));
      return { periods, finalHomeScore: 0, finalAwayScore: 0, scoresUnknown: true };
    }
  }
  return null;
}

export function normalisePbp(raw) {
  if (!raw) return null;
  if (raw.sets) return raw;
  if (!raw.periods) return null;
  const sets = raw.periods.map(period => {
    const plays = [];
    let prevHome = 0, prevAway = 0;
    for (const entry of (period.playbyplayStats || [])) {
      for (const play of (entry.plays || [])) {
        const hScore = play.homeScore, aScore = play.visitorScore;
        if (hScore === null || aScore === null) continue;
        if (hScore === prevHome && aScore === prevAway) continue;
        const text = play.playText || '';
        if (/\bsubs?\b/i.test(text) || /starters:/i.test(text)) continue;
        let player = 'Unknown', m;
        if      ((m = text.match(/^(?:Kill|Block solo) by ([^(.\n]+)/i)))  player = m[1].trim();
        else if ((m = text.match(/^Attack error by ([^(.\n]+)/i)))         player = m[1].trim().replace(/\.$/, '');
        else if ((m = text.match(/^Service ace \(([^)]+)\)/i)))            player = m[1].trim();
        plays.push({ home_score: hScore, away_score: aScore,
          scoring_team: hScore > prevHome ? 'home' : 'away', player });
        prevHome = hScore; prevAway = aScore;
      }
    }
    return { setNumber: period.periodNumber, plays };
  });
  return { sets };
}

export function extractId(input) {
  const m = input.trim().match(/\/game\/(\d+)/);
  if (m) return m[1];
  if (/^\d{5,}$/.test(input.trim())) return input.trim();
  return null;
}

export function extractGameMeta(rawData) {
  const summ   = rawData.summary || {};
  const bsMeta = rawData.boxscore || {};
  const ssMeta = rawData.scoring_summary || {};
  const gameInfo = summ.game || summ.gameInfo || bsMeta.game || bsMeta.gameInfo
                || ssMeta.game || ssMeta.gameInfo || summ || {};

  const rawDate = gameInfo.startDate || gameInfo.gameDate || gameInfo.date
                || bsMeta.startDate  || bsMeta.gameDate   || bsMeta.date
                || ssMeta.startDate  || ssMeta.date       || '';

  let gameDate = null;
  if (rawDate) {
    try {
      const d = new Date(rawDate);
      if (!isNaN(d)) {
        const mm   = String(d.getUTCMonth()+1).padStart(2,'0');
        const dd   = String(d.getUTCDate()).padStart(2,'0');
        const yyyy = d.getUTCFullYear();
        gameDate = `${mm}/${dd}/${yyyy}`;
      }
    } catch(e) {}
  }

  const venue = gameInfo.venue || gameInfo.facility || bsMeta.venue || {};
  const arena = venue.name || venue.facilityName || gameInfo.facilityName
              || bsMeta.facilityName || bsMeta.facility?.name || '';
  const city  = venue.city  || gameInfo.city  || bsMeta.city  || '';
  const st    = venue.state || venue.stateAbbr || gameInfo.state
              || bsMeta.state || bsMeta.stateAbbr || '';
  const gameLocation = (arena || city)
    ? [arena, [city, st].filter(Boolean).join(', ')].filter(Boolean).join(', ')
    : null;

  return { gameDate, gameLocation };
}
