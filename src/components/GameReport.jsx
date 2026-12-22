import { useEffect, useMemo, useRef, useState } from 'react';
import PlayerCard from './PlayerCard.jsx';
import PlayerInspector from './PlayerInspector.jsx';
import { findRPIValue, rpiToRank, seasonFromGameId, computeCategoryGIS, CATEGORIES } from '../lib/gis.js';
import { getSchoolColors } from '../data/schoolColors.js';
import TeamChip from './TeamChip.jsx';
import { hrefFor, navigate } from '../lib/router.js';
import { getTeamDisplayName } from '../data/teamNicknames.js';
import { loadPbpQualityForYear, loadPlayerSetboxForYear } from '../lib/DataContext.jsx';
import { filterPlayersBySets } from '../lib/setFilter.js';

// A player "participated" if they have any non-zero counting stat line.
// This is the visibility predicate for the roster grid and tug-of-war —
// we want players who took the floor even if their net GIS was negative
// (e.g. an OH who ran the full rotation but shot .100 on a rough night).
function hasStatLine(p) {
  return (
    (p.kills || 0) + (p.assists || 0) + (p.digs || 0) +
    (p.service_aces || 0) + (p.block_solos || 0) + (p.block_assists || 0) +
    (p.errors || 0) + (p.service_errors || 0) + (p.reception_errors || 0) +
    (p.blocking_errors || 0) + (p.ball_handling_errors || 0) +
    (p.total_attacks || 0) + (p.serve_attempts || 0) +
    (p.reception_attempts || 0) + (p.set_attempts || 0)
  ) > 0;
}

// Tug-of-war chart: per-category team-vs-team comparison. Sums each
// player's per-set computeCategoryGIS contribution × player.ns to get
// per-match category GIS, summed across the two team rosters. Each row
// is scaled to its own max (per-row scaling) so a category that's
// volume-light (e.g. Serving) reads "who won" as cleanly as a
// volume-heavy one (Attack). Bars use each team's brand primary color.
function TugOfWar({ mg, players }) {
  const home = mg.homeTeam;
  const away = mg.awayTeam;
  const homeColors = getSchoolColors(home);
  const awayColors = getSchoolColors(away);

  // Per-team category totals in per-match units.
  const totals = { [home]: {}, [away]: {} };
  for (const p of players) {
    if (!p || !hasStatLine(p)) continue;
    const team = p.team;
    if (team !== home && team !== away) continue;
    const cats = computeCategoryGIS(p, p.ns, p.avgLev, p.oppMod);
    for (const c of cats) {
      totals[team][c.key] = (totals[team][c.key] || 0) + c.gis * p.ns;
    }
  }

  const rows = CATEGORIES.map(({ key, label }) => {
    const h = totals[home][key] || 0;
    const a = totals[away][key] || 0;
    const max = Math.max(h, a, 0.0001);
    return {
      key, label,
      h, a,
      hPct: (h / max) * 100,
      aPct: (a / max) * 100,
      homeWon: h > a + 1e-6,
      awayWon: a > h + 1e-6,
    };
  });

  return (
    <section className="tug-of-war">
      <div className="tug-header">
        <div className="tug-team-name" style={{ color: homeColors.primary }}>{home}</div>
        <div className="tug-vs">CATEGORY GIS</div>
        <div className="tug-team-name" style={{ color: awayColors.primary }}>{away}</div>
      </div>
      <div className="tug-rows">
        {rows.map(r => (
          <div key={r.key} className="tug-row">
            <div className="tug-label">{r.label}</div>
            <div className="tug-bars">
              <div className={`tug-val tug-val-home${r.homeWon ? ' tug-win' : ''}`}>{r.h.toFixed(1)}</div>
              <div className="tug-track tug-track-home">
                <div className="tug-bar" style={{ width: `${r.hPct}%`, background: homeColors.primary }} />
              </div>
              <div className="tug-axis" />
              <div className="tug-track tug-track-away">
                <div className="tug-bar" style={{ width: `${r.aPct}%`, background: awayColors.primary }} />
              </div>
              <div className={`tug-val tug-val-away${r.awayWon ? ' tug-win' : ''}`}>{r.a.toFixed(1)}</div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

function TeamSection({ mg, allPlayers, teamName, teamNameFull, side, matchRanks, gameId, rpiByYear, onSelect, selectedPlayer, year }) {
  const players = allPlayers
    .filter(p => p.team === teamName && hasStatLine(p))
    .sort((a, b) => (b.pGIS ?? b.gisPlus) - (a.pGIS ?? a.gisPlus));

  if (!players.length) return null;

  const isWinner     = (side === 'home' && mg.hW > mg.aW) || (side === 'away' && mg.aW > mg.hW);
  const totalGIS     = players.reduce((s, p) => s + p.gis, 0);
  const totalGISPlus = players.reduce((s, p) => s + p.gisPlus, 0);
  const validPGIS    = players.filter(p => p.pGIS !== null).sort((a, b) => b.pGIS - a.pGIS);
  const rotationPGIS = validPGIS.length
    ? validPGIS.slice(0, 7).reduce((s, p) => s + p.pGIS, 0) / Math.min(validPGIS.length, 7)
    : null;
  // Prefer the explicit mg.season (set from the year dropdown) over the
  // gameId-range guess — that heuristic misbuckets games at season
  // boundaries when ContestIDs don't match the calibrated thresholds.
  const gameSeason = mg.season || seasonFromGameId(gameId || 0);
  const ownRpiVal  = findRPIValue(teamNameFull, teamName, gameId, rpiByYear, gameSeason);
  const ownRank    = rpiToRank(ownRpiVal, gameSeason, rpiByYear);
  // Opponent-modifier string removed: GIS+ now bakes in opp mod + efficiency
  // + set leverage, so surfacing the raw mod alongside the totals is noise.

  // Build gameData object to pass down to each PlayerCard for export
  const gameData = {
    opp:       side === 'home' ? mg.awayTeam : mg.homeTeam,
    homeTeam:  mg.homeTeam,
    awayTeam:  mg.awayTeam,
    homeScore: mg.hW,
    awayScore: mg.aW,
    date:      mg.gameDate,
    location:  mg.gameLocation,
    nSets:     mg.nSets,
    playerTeam: teamName,
  };

  return (
    <section className="team-section">
      <div className="team-hdr">
        <div className="team-hdr-left">
          {ownRank && <span className="rpi-rank-badge">RPI #{ownRank}</span>}
          <div className="team-name-lbl">
            <TeamChip team={teamName} size={20} />
            {year ? (
              <a
                href={hrefFor('teams', teamName, year)}
                onClick={e => { e.preventDefault(); navigate(hrefFor('teams', teamName, year)); }}
                style={{ color: 'inherit', textDecoration: 'none', borderBottom: '1px dashed currentColor' }}
                title={`View ${teamName} in the Teams tool (${year})`}
              >
                {getTeamDisplayName(teamName)}
              </a>
            ) : getTeamDisplayName(teamName)}
            {isWinner && <span className="winner-crown">🏆 WINNER</span>}
          </div>
        </div>
        <div className="team-totals">
          <span>GIS: <strong>{totalGIS.toFixed(2)}</strong></span>
          <span>GIS+: <strong className="t-gp">{totalGISPlus.toFixed(2)}</strong></span>
          {rotationPGIS !== null && (
            <span>Rotation pGIS: <strong className="t-pg">{rotationPGIS.toFixed(2)}</strong></span>
          )}
        </div>
      </div>
      <div className="pgrid">
        {players.map(p => (
          <PlayerCard
            key={p.name}
            p={p}
            rank={matchRanks.get(p)}
            animDelay={matchRanks.get(p) * 35}
            onSelect={onSelect}
            gameData={gameData}
            isSelected={selectedPlayer === p}
          />
        ))}
      </div>
    </section>
  );
}

export default function GameReport({ gameId, mg, year, isMock, rpiByYear, pgisTables, categoryPgisTables }) {
  const ref = useRef(null);
  const [selectedPlayer, setSelectedPlayer] = useState(null);
  const [pbpQuality, setPbpQuality] = useState(null);
  const [setboxData, setSetboxData] = useState(null);
  // 1-indexed set numbers currently selected. Empty → no filter (whole match).
  const [selectedSets, setSelectedSets] = useState([]);

  useEffect(() => {
    ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [mg]);

  // Reset set filter when the game changes — a filter from the
  // previous match is meaningless on a new one.
  useEffect(() => { setSelectedSets([]); setSelectedPlayer(null); }, [gameId]);

  // Lazy-load the per-match PBP-quality AND setbox files for this
  // game's year. One per-year file covers every game in that season,
  // so navigating between games in the same year hits the cache.
  const gameYearForFetch = mg.season || year;
  useEffect(() => {
    let cancelled = false;
    if (!gameYearForFetch) return;
    loadPbpQualityForYear(gameYearForFetch).then(data => {
      if (!cancelled) setPbpQuality(data);
    });
    loadPlayerSetboxForYear(gameYearForFetch).then(data => {
      if (!cancelled) setSetboxData(data);
    });
    return () => { cancelled = true; };
  }, [gameYearForFetch]);

  // Pull the current game's slice out of the loaded files. Shapes:
  //   pbpQualityForGame[set_num_str][player_key|school_key] = { srv, rcv, atk, set, hos }
  //   setboxForGame   [set_num_str][player_key|school_key] = [ k, e, ta, a, bs, ba, be, bhe, d, re, ra, sa, se, ste ]
  const pbpQualityForGame = (pbpQuality && gameId != null) ? pbpQuality[String(gameId)] : null;
  const setboxForGame     = (setboxData  && gameId != null) ? setboxData[String(gameId)]  : null;

  // Build the effective player list. When no sets are selected (or
  // all are), use the original match-level list so GIS / pGIS values
  // exactly match the whole-match baseline. Otherwise, reconstruct
  // each player's subset box-score line and re-run the GIS formula.
  const isFiltered = selectedSets.length > 0 && selectedSets.length < mg.nSets;
  const effectivePlayers = useMemo(() => {
    if (!isFiltered || !setboxForGame) return mg.players;
    return filterPlayersBySets({
      original: mg.players,
      setboxForGame,
      pbpQualityForGame,
      selectedSets,
      pgisTables: pgisTables || {},
    });
  }, [isFiltered, setboxForGame, pbpQualityForGame, mg.players, selectedSets, pgisTables]);
  const effectiveNSets = isFiltered ? selectedSets.length : mg.nSets;

  // Keep the inspector pointed at the same player across filter
  // changes by matching on name+team (the player object identity
  // changes when we rebuild stats under a filter).
  const inspectedPlayer = useMemo(() => {
    if (!selectedPlayer) return null;
    return effectivePlayers.find(
      p => p.name === selectedPlayer.name && p.team === selectedPlayer.team
    ) || null;
  }, [selectedPlayer, effectivePlayers]);

  const matchRanks = new Map();
  [...effectivePlayers]
    .filter(hasStatLine)
    .sort((a, b) => (b.pGIS ?? b.gisPlus) - (a.pGIS ?? a.gisPlus))
    .forEach((p, i) => matchRanks.set(p, i + 1));

  const activeCount = effectivePlayers.filter(hasStatLine).length;
  const hasPGIS     = effectivePlayers.some(p => p.pGIS !== null);

  // Toggle: clicking the already-selected card closes the inspector.
  // Otherwise it swaps to the new player (identity by name/team).
  function handleSelectPlayer(p) {
    setSelectedPlayer(prev => (
      prev && prev.name === p.name && prev.team === p.team ? null : p
    ));
  }

  // Toggle a single set in the selection. Clicking a selected set
  // removes it; clicking an unselected one adds it. Clicking the
  // only-selected set clears to "all sets" so the view can't be
  // stuck with an empty result.
  function toggleSet(sn) {
    setSelectedSets(prev => {
      if (prev.includes(sn)) {
        return prev.filter(x => x !== sn);
      }
      return [...prev, sn].sort((a, b) => a - b);
    });
  }
  function clearSetFilter() { setSelectedSets([]); }

  const setboxLoading = isFiltered === false && selectedSets.length === 0 && setboxData == null && mg.periods.length > 1;

  return (
    <div className={`report${selectedPlayer ? ' report-with-inspector' : ''}`} ref={ref}>
      <div className="rpt-header">
        <div className="rpt-eyebrow">
          NCAA D1 Women's Volleyball · Game {gameId}
          {isMock && <span style={{ color: '#fb923c', fontFamily: "'JetBrains Mono',monospace", fontSize: '0.65rem' }}> · DEMO DATA</span>}
          {mg.gameDate && ` · ${mg.gameDate}`}
          {mg.gameLocation && ` · ${mg.gameLocation}`}
        </div>
        {/* Print button — screen-only via .no-print. Fires the browser
            print dialog; the @media print rules take over from there. */}
        <button
          type="button"
          className="rpt-print-btn no-print"
          onClick={() => window.print()}
          title="Print or save this game report as PDF"
        >
          Print / PDF
        </button>
        <div className="rpt-title">{mg.result}</div>
        <div className="meta-row">
          <span className="meta-chip">
            Sets <strong>{isFiltered ? `${selectedSets.length}/${mg.nSets}` : mg.nSets}</strong>
          </span>
          <span className="meta-chip">Players <strong>{activeCount}</strong></span>
          {mg.gameDate && <span className="meta-chip">{mg.gameDate}</span>}
          {mg.gameLocation && <span className="meta-chip">{mg.gameLocation}</span>}
          {hasPGIS && !isFiltered && (
            <span className="meta-chip" style={{ borderColor: '#fb923c30', background: '#fb823c08', color: 'var(--pgis)' }}>
              pGIS <strong style={{ color: 'var(--pgis)' }}>active</strong>
            </span>
          )}
          {isFiltered && (
            <span className="meta-chip" style={{ borderColor: '#38bdf860', background: '#38bdf810', color: 'var(--accent)' }}>
              FILTERED: Set{selectedSets.length > 1 ? 's' : ''} <strong>{selectedSets.join(', ')}</strong>
            </span>
          )}
          {isFiltered && effectiveNSets < 3 && (
            <span className="meta-chip" style={{ borderColor: '#fb923c40', color: 'var(--muted)' }} title="pGIS baselines require ≥3 sets">
              pGIS <strong>—</strong> (need ≥3 sets)
            </span>
          )}
        </div>
        {!mg.scoresUnknown && mg.periods.length > 0 && (
          <>
            <div className="set-chips">
              {mg.periods.map((p, i) => {
                const sn = i + 1;
                const homeWon = p.homeScore > p.awayScore;
                const active = selectedSets.includes(sn);
                // When nothing is selected, ALL sets render as "unfiltered
                // default" (not-active) with a hover affordance. Once at
                // least one chip is clicked, non-selected chips become
                // visibly muted so the filter state is unambiguous.
                const dimmed = selectedSets.length > 0 && !active;
                const canFilter = !!setboxForGame;
                return (
                  <button
                    key={i}
                    type="button"
                    className={`set-chip set-chip-btn${active ? ' set-chip-active' : ''}${dimmed ? ' set-chip-dim' : ''}`}
                    onClick={() => canFilter && toggleSet(sn)}
                    disabled={!canFilter}
                    title={canFilter
                      ? (active ? `Set ${sn} — click to remove from filter` : `Click to view only set ${sn} (toggles multi-select)`)
                      : 'per-set data still loading'}
                    style={{ cursor: canFilter ? 'pointer' : 'default', background: 'none', border: 'none', padding: 0, font: 'inherit', color: 'inherit' }}
                  >
                    <span className="set-chip-label">SET {sn}</span>
                    <span>
                      <strong className={homeWon ? 'set-chip-win' : ''}>{p.homeScore}</strong>
                      –
                      <strong className={homeWon ? '' : 'set-chip-win'}>{p.awayScore}</strong>
                    </span>
                  </button>
                );
              })}
              {selectedSets.length > 0 && (
                <button
                  type="button"
                  className="set-chip-btn"
                  onClick={clearSetFilter}
                  title="Clear set filter — show whole match"
                  style={{ cursor: 'pointer', background: 'none', border: '1px dashed #64748b60', borderRadius: '0.35rem', padding: '0.2rem 0.5rem', font: "0.65rem 'JetBrains Mono',monospace", color: 'var(--muted)' }}
                >
                  ALL SETS
                </button>
              )}
            </div>
            {setboxLoading && (
              <div style={{ fontSize: '0.6rem', color: 'var(--muted)', marginTop: '0.35rem', fontFamily: "'JetBrains Mono',monospace" }}>
                loading per-set stats…
              </div>
            )}
          </>
        )}
      </div>

      <div className="formula-bar">
        <div className="formula-lines">
          <div className="formula-eq">
            <strong>GIS</strong> — volume &amp; leverage of positive actions per set, penalized for errors.
          </div>
          <div className="formula-eq">
            <strong className="gp">GIS+</strong> — GIS adjusted for opponent strength (RPI).
          </div>
          <div className="formula-eq">
            <strong className="pg">pGIS</strong> — 0–10 percentile score vs D1 peers at the same position.
          </div>
        </div>
      </div>

      <TugOfWar mg={mg} players={effectivePlayers} />

      <TeamSection
        mg={mg} allPlayers={effectivePlayers}
        teamName={mg.homeTeam} teamNameFull={mg.homeTeamFull}
        side="home" matchRanks={matchRanks} gameId={gameId} year={year}
        rpiByYear={rpiByYear} onSelect={handleSelectPlayer} selectedPlayer={inspectedPlayer}
      />
      <TeamSection
        mg={mg} allPlayers={effectivePlayers}
        teamName={mg.awayTeam} teamNameFull={mg.awayTeamFull}
        side="away" matchRanks={matchRanks} gameId={gameId} year={year}
        rpiByYear={rpiByYear} onSelect={handleSelectPlayer} selectedPlayer={inspectedPlayer}
      />

      {inspectedPlayer && (
        <PlayerInspector
          p={inspectedPlayer}
          onClose={() => setSelectedPlayer(null)}
          nSets={effectiveNSets}
          categoryPgisTables={categoryPgisTables}
          pbpQualityForGame={pbpQualityForGame}
          selectedSets={selectedSets}
        />
      )}

      <div className="rpt-footer">
        Game {gameId}<br />
        pGIS tiers: ELITE ≥9.5 · IMPACT ≥8.5 · SOLID ≥7.5 · GOOD ≥6.0 · AVG ≥4.0 · BELOW ≥2.0 · LTD &lt;2<br />
        pGIS baseline derived from all D1 matches between 2022 and 2025
      </div>
    </div>
  );
}
