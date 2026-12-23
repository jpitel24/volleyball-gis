"""
build_efficiency_baselines.py — per-category × per-position distribution
tables for the GIS+ efficiency modifier.

Each category → position_group entry holds:
  - mean  : qualified-cohort average of the headline efficiency metric
  - sd    : sample standard deviation of the same
  - p     : sorted percentile ladder (one entry per qualified player in
            the cohort). Lookup = binary-searched to a percentile ∈ [0, 1]
            (same shape as pgis_tables.json).

Cohort scope: qualified player-seasons from 2022-2025, the frozen pGIS
baseline window. 2026 (the live season) is excluded so the distribution
doesn't shift mid-year.

Metric per category (headline that the GIS+ formula will modify):
  attack    → HIT% = (kills - errors) / total_attacks
              computed from the per-match CSV; qualifies at 100 attempts.
  serving   → SRV+ = effectivePct from wvb_serve_quality (ace+great/tot)
  receiving → REC% = greatPct from wvb_reception_quality
  setting   → SET HIT% = hitPctOffSets from wvb_set_quality
  defense   → DIG+ = greatPct from wvb_dig_quality

Blocking is intentionally omitted — BLK+ is already a rate baked into
the raw counters and we don't apply a separate efficiency modifier.

Output: public/data/efficiency_baselines.json

Usage:
  py -X utf8 scripts/build_efficiency_baselines.py
"""
from __future__ import annotations

import csv
import json
import math
import sys
from collections import defaultdict
from pathlib import Path

# Match the frontend's POS_GROUP_MAP (src/lib/gis.js).
POS_GROUP_MAP = {
    "S":  "S",
    "OH": "OH", "RS": "OH", "OPP": "OH", "OP": "OH", "O": "OH",
    "OPPOSITE": "OH", "OPPO": "OH", "OUTSIDE": "OH", "OS": "OH",
    "MB": "MB", "MH": "MB",
    "L":  "L",  "DS": "L",  "LB": "L",
}


def pos_group(raw: str | None) -> str | None:
    if not raw:
        return None
    key = raw.upper().split("/")[0].strip()
    return POS_GROUP_MAP.get(key)


# Baseline window: frozen 2022-2025 cohort; 2026 excluded so live-season
# shifts don't drift the modifier's anchor.
BASELINE_YEARS = (2022, 2023, 2024, 2025)

# HIT% qualification: match NCAA convention (≥100 attempts over the season).
MIN_ATTEMPTS_FOR_HIT_PCT = 100


def load_season_positions(year: int) -> dict[tuple[str, str], str]:
    """Modal position per (lowercased player, lowercased team) for the
    given year. Returns {} if the CSV isn't present (shouldn't happen
    for baseline years)."""
    path = Path(f"public/data/wvb_playermatch_div1_{year}.csv")
    if not path.exists():
        print(f"[effbase]   WARN: {path} missing, skipping positions",
              file=sys.stderr)
        return {}

    # (player, team) → {pos: count}
    counts: dict[tuple[str, str], dict[str, int]] = defaultdict(
        lambda: defaultdict(int)
    )
    with path.open("r", encoding="utf-8", errors="replace", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            player = (row.get("Player") or "").strip().lower()
            team   = (row.get("Team")   or "").strip().lower()
            pos    = (row.get("P")      or "").strip()
            if not player or not team or not pos:
                continue
            counts[(player, team)][pos] += 1

    out: dict[tuple[str, str], str] = {}
    for key, dist in counts.items():
        modal_pos, _ = max(dist.items(), key=lambda x: x[1])
        out[key] = modal_pos
    return out


def load_hit_pct_per_season(year: int) -> list[tuple[str, str, float]]:
    """Returns [(player_key, team_key, hit_pct), ...] for qualified
    (≥ MIN_ATTEMPTS_FOR_HIT_PCT) player-seasons."""
    path = Path(f"public/data/wvb_playermatch_div1_{year}.csv")
    if not path.exists():
        return []

    # (player, team) → [kills, errors, attempts]
    tot: dict[tuple[str, str], list[int]] = defaultdict(lambda: [0, 0, 0])
    with path.open("r", encoding="utf-8", errors="replace", newline="") as f:
        reader = csv.DictReader(f)
        for row in reader:
            player = (row.get("Player") or "").strip().lower()
            team   = (row.get("Team")   or "").strip().lower()
            if not player or not team:
                continue
            try:
                k  = int(row.get("Kills")        or 0)
                e  = int(row.get("Errors")       or 0)
                ta = int(row.get("TotalAttacks") or 0)
            except ValueError:
                continue
            agg = tot[(player, team)]
            agg[0] += k
            agg[1] += e
            agg[2] += ta

    out: list[tuple[str, str, float]] = []
    for (player, team), (k, e, ta) in tot.items():
        if ta < MIN_ATTEMPTS_FOR_HIT_PCT:
            continue
        out.append((player, team, (k - e) / ta))
    return out


def load_qualified_from_quality_json(path: Path, metric_key: str
                                     ) -> list[tuple[str, str, float]]:
    """Returns [(player_key, team_key, metric_value), ...] for qualified
    entries in the given quality JSON. Keys are the '<player>|<team>|<year>'
    style the builders emit."""
    if not path.exists():
        print(f"[effbase]   WARN: {path} missing, skipping",
              file=sys.stderr)
        return []
    data = json.loads(path.read_text(encoding="utf-8"))
    out: list[tuple[str, str, float]] = []
    for lookup_key, rec in data.items():
        if not rec or not rec.get("qualified"):
            continue
        val = rec.get(metric_key)
        if val is None or not isinstance(val, (int, float)) or math.isnan(val):
            continue
        # Lookup keys: '<player>|<team>|<year>'
        parts = lookup_key.split("|")
        if len(parts) < 3:
            continue
        player = parts[0].strip().lower()
        team   = parts[1].strip().lower()
        if not player or not team:
            continue
        out.append((player, team, float(val)))
    return out


def summarize(values: list[float]) -> dict:
    """Compute mean, sample standard deviation, and the sorted ladder
    for percentile lookup. Returns None (as empty dict) when the cohort
    is too small to be useful (<10 players)."""
    n = len(values)
    if n < 10:
        return None
    mean = sum(values) / n
    if n > 1:
        var = sum((v - mean) ** 2 for v in values) / (n - 1)
        sd  = math.sqrt(var)
    else:
        sd = 0.0
    ladder = sorted(values)
    return {
        "n":    n,
        "mean": round(mean, 6),
        "sd":   round(sd,   6),
        # Store the ladder so a frontend binary search finds the percentile
        # of any new value. Pre-rounded to 6 decimals to keep file size down.
        "p":    [round(v, 6) for v in ladder],
    }


def main() -> None:
    # category → position_group → list[float]
    buckets: dict[str, dict[str, list[float]]] = defaultdict(lambda: defaultdict(list))

    # Build position map across all baseline years (position can drift
    # year to year for a transfer / position change — use per-year).
    pos_by_year: dict[int, dict[tuple[str, str], str]] = {}
    for year in BASELINE_YEARS:
        print(f"[effbase] loading positions for {year}")
        pos_by_year[year] = load_season_positions(year)

    for year in BASELINE_YEARS:
        print(f"[effbase] loading {year} quality files")
        pos_map = pos_by_year[year]

        def tag(cat: str, trios: list[tuple[str, str, float]]) -> None:
            for player, team, val in trios:
                raw_pos = pos_map.get((player, team))
                grp = pos_group(raw_pos)
                if not grp:
                    continue
                buckets[cat][grp].append(val)

        # attack ← HIT% from per-match CSV
        tag("attack",    load_hit_pct_per_season(year))

        # serving ← SRV+ (effectivePct)
        tag("serving",   load_qualified_from_quality_json(
            Path(f"public/data/wvb_serve_quality_{year}.json"),
            "effectivePct",
        ))

        # receiving ← REC% (greatPct)
        tag("receiving", load_qualified_from_quality_json(
            Path(f"public/data/wvb_reception_quality_{year}.json"),
            "greatPct",
        ))

        # setting ← SET HIT% (hitPctOffSets)
        tag("setting",   load_qualified_from_quality_json(
            Path(f"public/data/wvb_set_quality_{year}.json"),
            "hitPctOffSets",
        ))

        # defense ← DIG+ (greatPct)
        tag("defense",   load_qualified_from_quality_json(
            Path(f"public/data/wvb_dig_quality_{year}.json"),
            "greatPct",
        ))

    # Summarize each (category, position_group) bucket.
    out: dict[str, dict] = {}
    print()
    print(f"[effbase] baseline cohort spans {BASELINE_YEARS[0]}-{BASELINE_YEARS[-1]}")
    print("[effbase] summary (mean / sd / n):")
    for cat in ("attack", "serving", "receiving", "setting", "defense"):
        out[cat] = {}
        for grp in ("OH", "MB", "S", "L"):
            vals = buckets[cat].get(grp, [])
            summ = summarize(vals)
            if summ is None:
                print(f"  {cat:10s} {grp:3s}  n={len(vals):>4}  (too few — skipped)")
                continue
            out[cat][grp] = summ
            print(f"  {cat:10s} {grp:3s}  "
                  f"n={summ['n']:>4}  mean={summ['mean']:+.4f}  sd={summ['sd']:.4f}")

    out_path = Path("public/data/efficiency_baselines.json")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(out, separators=(",", ":")), encoding="utf-8")
    size_kb = out_path.stat().st_size / 1024
    print()
    print(f"[effbase] wrote {out_path}  ({size_kb:.0f} KB)")


if __name__ == "__main__":
    main()
