import { createContext, useContext, useEffect, useState } from 'react';

const DataContext = createContext(null);

// Per-year per-match PBP-quality aggregate is 20+ MB, lazy-loaded on
// demand (only when a Game Report is open). Cached module-wide so
// repeat navigations within the session hit memory.
const _pbpQualityCache = {};  // year -> Promise<object>
export function loadPbpQualityForYear(year) {
  if (!year) return Promise.resolve(null);
  if (!(year in _pbpQualityCache)) {
    _pbpQualityCache[year] = fetch(`/data/wvb_pbp_quality_by_match_${year}.json`)
      .then(r => r.ok ? r.json() : null)
      .catch(() => null);
  }
  return _pbpQualityCache[year];
}

// Per-year per-match player-setbox aggregate (~20 MB). Same lazy
// pattern as pbp_quality — only loaded when a Game Report asks for
// per-set stats. Keyed by contest_id -> set_num -> player_key -> array.
const _playerSetboxCache = {};  // year -> Promise<object>
export function loadPlayerSetboxForYear(year) {
  if (!year) return Promise.resolve(null);
  if (!(year in _playerSetboxCache)) {
    _playerSetboxCache[year] = fetch(`/data/wvb_player_setbox_${year}.json`)
      .then(r => r.ok ? r.json() : null)
      .catch(() => null);
  }
  return _playerSetboxCache[year];
}

export function DataProvider({ children }) {
  const [data, setData] = useState({
    pgisTables:         null,
    rpiByYear:          null,
    categoryPgisTables: null,
    receptionQuality:   null,   // { "<player_key>|<school_key>|<year>": { ... } }
    serveQuality:       null,
    setQuality:         null,
    digQuality:         null,
    loading:            true,
    error:              null,
  });

  useEffect(() => {
    async function load() {
      try {
        const safeJson = r => r.ok ? r.json().catch(() => null) : null;

        // Per-year quality JSONs are keyed by '<player>|<school>|<year>'
        // so merging across years stays unique. Years that haven't been
        // backfilled yet 404 → null → silently skipped.
        async function loadAcrossYears(template) {
          const years = [2022, 2023, 2024, 2025, 2026];
          const results = await Promise.all(
            years.map(y => fetch(template.replace('{year}', y)).then(safeJson))
          );
          const merged = {};
          for (const r of results) if (r) Object.assign(merged, r);
          return Object.keys(merged).length > 0 ? merged : null;
        }

        const [
          pgisTables, rpiByYear, categoryPgisTables,
          receptionQuality, serveQuality, setQuality, digQuality,
        ] = await Promise.all([
          fetch('/data/pgis_tables.json').then(safeJson),
          fetch('/data/historical_rpi.json').then(safeJson),
          fetch('/data/category_pgis_tables.json').then(safeJson),
          loadAcrossYears('/data/wvb_reception_quality_{year}.json'),
          loadAcrossYears('/data/wvb_serve_quality_{year}.json'),
          loadAcrossYears('/data/wvb_set_quality_{year}.json'),
          loadAcrossYears('/data/wvb_dig_quality_{year}.json'),
        ]);
        setData({
          pgisTables, rpiByYear, categoryPgisTables,
          receptionQuality, serveQuality, setQuality, digQuality,
          loading: false, error: null,
        });
      } catch (e) {
        setData(d => ({ ...d, loading: false, error: e.message }));
      }
    }
    load();
  }, []);

  return <DataContext.Provider value={data}>{children}</DataContext.Provider>;
}

export function useData() {
  return useContext(DataContext);
}
