"""
build_gis_plus_v2.py — GIS+ builder (Phase 7B: position-aware efficiency).

Reads per-match box scores, per-match PBP efficiency tiers, per-set
hit-off-set (HOS) touches, per-season efficiency baselines keyed by
position group, and opponent RPI; applies the per-skill percentile-
mapped multiplier formula on a per-match basis, and writes a per-match
GIS+ CSV.

Efficiency metrics (headline rates matching the frontend QualityCells):
    attack     HIT%     (Kills − Errors) / TotalAttacks
    serving    SRV+     (srv_ace + srv_great) / srv_total
    receiving  REC%     rec_great / rec_total
    setting    SET HIT% (hos_kills − hos_errors) / hos_attempts
    defense    DIG+     dig_great / dig_total

Block has NO efficiency modifier — raw volume only (m_blk = 1.0).

Per-skill multiplier (percentile mapping + shrinkage):
    pct     = position-group percentile of eff in the season ladder
    m_raw   = 0.6 + 0.8 × pct               (range [0.6, 1.4])
    trust   = attempts / (attempts + N0)
    m_final = trust × m_raw + (1 − trust) × 1.0

Players with zero attempts in a skill get m = 1.0 (no signal, no adjustment).

GIS+ formula (per match):
    positive_atk = Kills × 1.0 × m_atk
    positive_blk = (BlockSolos + 0.5·BlockAssists) × 1.0            # no modifier
    positive_set = Assists × 0.5 × m_set
    positive_srv = Aces × 1.0 × m_srv
    positive_rec = (RetAtt − RErr) × 0.25 × m_rec
    positive_dig = Digs × 0.25 × m_dig

    errors_total = Errors + BErr + BHE + SErr + RErr
    raw_gis_plus = Σ positive_* − errors_total
    GIS+         = raw_gis_plus × OpponentModifier (flipped for negatives)

Inputs:
    public/data/wvb_playermatch_div1_<year>.csv
    scripts/.pbp-build/per_match_efficiency_<year>.parquet
    public/data/wvb_pbp_quality_by_match_<year>.json   (HOS counters)
    public/data/efficiency_baselines.json              (nested per position)
    public/data/historical_rpi.json

Output:
    public/data/gis_plus_v2_<year>.csv

Usage:
    py -X utf8 scripts/build_gis_plus_v2.py --year 2024
    py -X utf8 scripts/build_gis_plus_v2.py --year all
"""
from __future__ import annotations

import argparse
import bisect
import csv
import json
import math
import re
import sys
import time
from collections import defaultdict
from pathlib import Path

import pandas as pd

DATA_DIR     = Path("public/data")
PME_TEMPLATE = "scripts/.pbp-build/per_match_efficiency_{year}.parquet"
CSV_TEMPLATE = "public/data/wvb_playermatch_div1_{year}.csv"
PBP_QBM_TEMPLATE = "public/data/wvb_pbp_quality_by_match_{year}.json"
RPI_PATH     = DATA_DIR / "historical_rpi.json"
BL_PATH      = DATA_DIR / "efficiency_baselines.json"
OUT_TEMPLATE = "public/data/gis_plus_v2_{year}.csv"

# ── Multiplier parameters ─────────────────────────────────────────────────────
# "Attempts at which trust hits 50%" per skill. Larger N0 → slower trust growth.
N0 = {
    "receiving": 10,
    "serving":    8,
    "setting":   30,
    "attack":    10,
    "defense":    8,
}
MOD_LO = 0.6   # endpoint when percentile = 0
MOD_HI = 1.4   # endpoint when percentile = 1

# ── Skill weights (unchanged from v1) ─────────────────────────────────────────
WEIGHT = {
    "atk": 1.0,
    "blk": 1.0,
    "set": 0.5,
    "srv": 1.0,
    "rec": 0.25,
    "dig": 0.25,
}

# ── Opponent modifier (unchanged) ─────────────────────────────────────────────
OPP_BOOST_CAP    = 1.20
OPP_DISCOUNT_CAP = 0.55
OPP_BOOST_PCT    = 0.20
OPP_DISCOUNT_PCT = 0.45

# ── Position group map (mirrors src/lib/gis.js and build_efficiency_baselines) ─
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
    key = str(raw).upper().split("/")[0].strip()
    return POS_GROUP_MAP.get(key)


def is_nan(x) -> bool:
    try:
        return isinstance(x, float) and x != x
    except Exception:
        return False


def normalize_team(name: str) -> str:
    if not name:
        return ""
    return re.sub(r"\s*\(AQ\)\s*", "", name).strip()


def load_rpi(path: Path) -> dict:
    raw = json.loads(path.read_text(encoding="utf-8"))
    per_season = {}
    for season, team_map in raw.items():
        teams, numeric = {}, []
        for k, v in team_map.items():
            if k.startswith("_"):
                continue
            teams[k] = v
            if v is not None and not is_nan(v):
                numeric.append(v)
        if not numeric:
            continue
        numeric_sorted = sorted(numeric)
        median = numeric_sorted[len(numeric_sorted) // 2]
        per_season[season] = {
            "teams": teams,
            "neutral_point": median,
            "min": min(numeric), "max": max(numeric),
        }
    return per_season


def resolve_season_rpi(rpi: dict, year: int) -> tuple[dict | None, int | None]:
    for offset in range(0, 10):
        candidate = year - offset
        info = rpi.get(str(candidate)) or rpi.get(candidate)
        if info is None:
            continue
        if offset > 0:
            print(f"[gisv2] NOTE: no RPI for {year}; falling back to "
                  f"{candidate} RPI (final).", file=sys.stderr)
        return info, candidate
    return None, None


def opp_modifier(opp_rpi: float, season_info: dict) -> float:
    np_ = season_info["neutral_point"]
    mn, mx = season_info["min"], season_info["max"]
    if opp_rpi >= np_:
        if mx == np_:
            return 1.0
        return min(1.0 + OPP_BOOST_PCT * (opp_rpi - np_) / (mx - np_), OPP_BOOST_CAP)
    if np_ == mn:
        return 1.0
    return max(1.0 - OPP_DISCOUNT_PCT * (np_ - opp_rpi) / (np_ - mn), OPP_DISCOUNT_CAP)


def lookup_opp_rpi(opp_name: str, season_info: dict) -> float:
    norm = normalize_team(opp_name)
    rpi = season_info["teams"].get(norm)
    if rpi is not None and not is_nan(rpi):
        return rpi
    return season_info["min"]


# ── Baseline lookup with position-group fallback ──────────────────────────────

def pick_baseline(bl: dict, category: str, pg: str | None) -> dict | None:
    """Return the baseline entry for (category, position group), with
    fallbacks. For setting, MB setters are rare and the OH/MB attack
    archetype doesn't apply; fall back to the Setter baseline."""
    cat = bl.get(category) or {}
    if pg and pg in cat:
        return cat[pg]
    if category == "setting" and pg == "MB" and "S" in cat:
        return cat["S"]
    return None


# ── Percentile mapping + shrinkage multiplier ─────────────────────────────────

def percentile_of(eff: float, ladder: list[float]) -> float:
    """Position of `eff` in the sorted ladder as a fraction in [0, 1]."""
    n = len(ladder)
    if n == 0:
        return 0.5
    if eff <= ladder[0]:
        return 0.0
    if eff >= ladder[-1]:
        return 1.0
    return bisect.bisect_right(ladder, eff) / n


def multiplier(eff: float, attempts: int, baseline: dict | None, n0: int) -> float:
    """Per-match multiplier via percentile mapping + shrinkage.
    attempts <= 0 or missing baseline → 1.0 (no signal, no adjustment)."""
    if baseline is None or attempts <= 0 or eff is None or (isinstance(eff, float) and math.isnan(eff)):
        return 1.0
    ladder = baseline.get("p") or []
    if not ladder:
        return 1.0
    pct = percentile_of(eff, ladder)
    m_raw = MOD_LO + (MOD_HI - MOD_LO) * pct
    trust = attempts / (attempts + n0)
    return trust * m_raw + (1.0 - trust) * 1.0


# ── Per-skill scalars (match QualityCells rates) ─────────────────────────────

def scalar_atk(row) -> tuple[float, int]:
    att = row["TotalAttacks"]
    if att <= 0:
        return float("nan"), 0
    return (row["Kills"] - row["Errors"]) / att, int(att)


def scalar_srv(row) -> tuple[float, int]:
    total = (row["srv_ace"] + row["srv_great"] + row["srv_good"]
             + row["srv_bad"] + row["srv_err"])
    if total <= 0:
        return float("nan"), 0
    return (row["srv_ace"] + row["srv_great"]) / total, int(total)


def scalar_rec(row) -> tuple[float, int]:
    total = row["rec_great"] + row["rec_good"] + row["rec_bad"]
    if total <= 0:
        return float("nan"), 0
    return row["rec_great"] / total, int(total)


def scalar_set(row) -> tuple[float, int]:
    """SET HIT% off-sets. Needs HOS counters joined onto the row."""
    att = row.get("hos_att", 0) or 0
    if att <= 0:
        return float("nan"), 0
    return (row["hos_k"] - row["hos_e"]) / att, int(att)


def scalar_dig(row) -> tuple[float, int]:
    total = row["dig_great"] + row["dig_good"] + row["dig_bad"]
    if total <= 0:
        return float("nan"), 0
    return row["dig_great"] / total, int(total)


# ── HOS per-match aggregation from pbp_quality_by_match.json ──────────────────

def load_hos_per_match(year: int, cid_to_date: dict[int, str]
                       ) -> dict[tuple, tuple[int, int, int]]:
    """Returns {(date_key, player_key, school_key): (att, kills, errors)}.

    The pbp_quality_by_match JSON is keyed by PBP contest_id, which uses a
    DIFFERENT numbering from the box-score CSV's ContestID. So we translate
    PBP contest_id → match_date via the per_match_efficiency parquet's
    (contest_id, match_date) pairs, then key HOS by date (which uniquely
    identifies a match across both number spaces, matching how the box
    score and per-match efficiency are joined elsewhere in this builder)."""
    path = Path(PBP_QBM_TEMPLATE.format(year=year))
    if not path.exists():
        print(f"[gisv2 {year}] WARN: {path} missing — SET HIT% will be unavailable",
              file=sys.stderr)
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    out: dict[tuple, list[int]] = {}
    for mid, sets in data.items():
        date_key = cid_to_date.get(str(mid)) or cid_to_date.get(mid)
        if not date_key:
            continue
        for set_num, players in sets.items():
            if not isinstance(players, dict):
                continue
            for pkey, p in players.items():
                hos = p.get("hos") if isinstance(p, dict) else None
                if not hos or len(hos) < 3:
                    continue
                att, k, e = int(hos[0]), int(hos[1]), int(hos[2])
                if att == 0 and k == 0 and e == 0:
                    continue
                parts = pkey.split("|", 1)
                if len(parts) != 2:
                    continue
                player = parts[0].strip().lower()
                school = parts[1].strip().lower()
                key = (date_key, player, school)
                agg = out.setdefault(key, [0, 0, 0])
                agg[0] += att
                agg[1] += k
                agg[2] += e
    return {k: tuple(v) for k, v in out.items()}


# ── Per-year build ────────────────────────────────────────────────────────────

def build_year(year: int, rpi: dict, bl: dict) -> Path:
    csv_path = Path(CSV_TEMPLATE.format(year=year))
    pme_path = Path(PME_TEMPLATE.format(year=year))
    out_path = Path(OUT_TEMPLATE.format(year=year))

    if not csv_path.exists():
        print(f"ERROR: {csv_path} not found", file=sys.stderr); sys.exit(1)
    if not pme_path.exists():
        print(f"ERROR: {pme_path} not found", file=sys.stderr); sys.exit(1)

    t0 = time.time()
    print(f"[gisv2 {year}] loading box scores …")
    box = pd.read_csv(csv_path)
    print(f"[gisv2 {year}] loading per-match efficiency …")
    pme = pd.read_parquet(pme_path)

    # Build PBP contest_id → match_date map from the parquet — the JSON
    # uses PBP contest_ids, which don't match the box-score ContestIDs.
    cid_to_date = (pme[["contest_id", "match_date"]]
                   .dropna()
                   .drop_duplicates()
                   .assign(match_date=lambda d: d["match_date"].astype("string").str.strip())
                   .set_index("contest_id")["match_date"].to_dict())

    print(f"[gisv2 {year}] loading HOS from pbp_quality_by_match …")
    hos_map = load_hos_per_match(year, cid_to_date)
    print(f"[gisv2 {year}]   {len(hos_map):,} (date × player × school) HOS entries")

    # Join keys
    box["player_key"] = box["Player"].astype("string").str.lower().str.strip()
    box["school_key"] = box["Team"].astype("string").str.lower().str.strip()
    box["date_key"]   = box["Date"].astype("string").str.strip()
    pme["date_key"]   = pme["match_date"].astype("string").str.strip()

    pme_cols = [c for c in pme.columns
                if c.startswith(("rec_", "srv_", "set_", "dig_"))]
    merged = box.merge(
        pme[["date_key", "player_key", "school_key"] + pme_cols],
        on=["date_key", "player_key", "school_key"], how="left",
    )
    for c in pme_cols:
        merged[c] = merged[c].fillna(0).astype("int32")
    print(f"[gisv2 {year}] {len(merged):,} player-match rows")

    # HOS join via (date_key, player_key, school_key)
    def hos_lookup(r):
        return hos_map.get((r["date_key"], r["player_key"], r["school_key"]),
                           (0, 0, 0))

    hos_vals = merged.apply(hos_lookup, axis=1)
    merged["hos_att"] = [v[0] for v in hos_vals]
    merged["hos_k"]   = [v[1] for v in hos_vals]
    merged["hos_e"]   = [v[2] for v in hos_vals]

    # Modal position per (player, team) for the year — stable position group
    # across the whole season, so a hitter who serves one game doesn't suddenly
    # get baselined against "S" for that match.
    pos_counts: dict[tuple[str, str], dict[str, int]] = defaultdict(
        lambda: defaultdict(int)
    )
    for _, r in merged[["player_key", "school_key", "P"]].iterrows():
        p = str(r["P"]).strip() if pd.notna(r["P"]) else ""
        if p:
            pos_counts[(r["player_key"], r["school_key"])][p] += 1
    modal_pos: dict[tuple[str, str], str] = {}
    for key, dist in pos_counts.items():
        modal_pos[key] = max(dist.items(), key=lambda x: x[1])[0]

    merged["pos_group"] = merged.apply(
        lambda r: pos_group(modal_pos.get((r["player_key"], r["school_key"]))),
        axis=1,
    )

    # Opponent modifier
    season_info, _ = resolve_season_rpi(rpi, year)
    if season_info is None:
        print(f"ERROR: no RPI data for {year} or any prior season",
              file=sys.stderr); sys.exit(1)

    print(f"[gisv2 {year}] computing opponent modifiers …")
    opp_rpis = merged["Opponent Team"].apply(lambda o: lookup_opp_rpi(o, season_info))
    opp_mods = opp_rpis.apply(lambda r: opp_modifier(r, season_info))
    merged["OpponentRPI"]      = opp_rpis
    merged["OpponentModifier"] = opp_mods

    print(f"[gisv2 {year}] computing per-match scalars + multipliers …")
    pme_count_cols = pme_cols

    def compute(row):
        pg = row["pos_group"]

        eff_atk, n_atk = scalar_atk(row)
        eff_srv, n_srv = scalar_srv(row)
        eff_rec, n_rec = scalar_rec(row)
        eff_set, n_set = scalar_set(row)
        eff_dig, n_dig = scalar_dig(row)

        m_atk = multiplier(eff_atk, n_atk, pick_baseline(bl, "attack",    pg), N0["attack"])
        m_srv = multiplier(eff_srv, n_srv, pick_baseline(bl, "serving",   pg), N0["serving"])
        m_rec = multiplier(eff_rec, n_rec, pick_baseline(bl, "receiving", pg), N0["receiving"])
        m_set = multiplier(eff_set, n_set, pick_baseline(bl, "setting",   pg), N0["setting"])
        m_dig = multiplier(eff_dig, n_dig, pick_baseline(bl, "defense",   pg), N0["defense"])
        m_blk = 1.0  # no modifier for block — raw volume only

        # Positive volumes
        vol_atk = row["Kills"]
        vol_blk = row["BlockSolos"] + 0.5 * row["BlockAssists"]
        vol_set = row["Assists"]
        vol_srv = row["Aces"]
        vol_rec = row["RetAtt"] - row["RErr"]
        vol_dig = row["Digs"]

        pos_atk = vol_atk * WEIGHT["atk"] * m_atk
        pos_blk = vol_blk * WEIGHT["blk"] * m_blk
        pos_set = vol_set * WEIGHT["set"] * m_set
        pos_srv = vol_srv * WEIGHT["srv"] * m_srv
        pos_rec = vol_rec * WEIGHT["rec"] * m_rec
        pos_dig = vol_dig * WEIGHT["dig"] * m_dig

        errors_total = (row["Errors"] + row["BErr"] + row["BHE"]
                        + row["SErr"] + row["RErr"])

        # Base GIS: volume only, no efficiency modifier, no opp modifier.
        gis = (vol_atk * WEIGHT["atk"]
             + vol_blk * WEIGHT["blk"]
             + vol_set * WEIGHT["set"]
             + vol_srv * WEIGHT["srv"]
             + vol_rec * WEIGHT["rec"]
             + vol_dig * WEIGHT["dig"]
             - errors_total)

        raw_gis_plus = pos_atk + pos_blk + pos_set + pos_srv + pos_rec + pos_dig - errors_total
        # Flip opp modifier symmetrically for negatives: a bad game against
        # a weak opponent should be punished more than vs. a strong one.
        opp = row["OpponentModifier"]
        eff_opp = opp if raw_gis_plus >= 0 else (2.0 - opp)
        gis_plus = raw_gis_plus * eff_opp

        ta = row["TotalAttacks"]
        hit_pct = (row["Kills"] - row["Errors"]) / ta if ta > 0 else 0.0
        passes = vol_rec

        ctx_missing = (row["hos_att"] == 0
                       and all(row[c] == 0 for c in pme_count_cols))

        return pd.Series({
            "HitPct": hit_pct,
            "Passes": passes,
            "GIS":    gis,

            "m_atk": m_atk, "m_blk": m_blk, "m_set": m_set,
            "m_srv": m_srv, "m_rec": m_rec, "m_dig": m_dig,
            "pos_atk": pos_atk, "pos_blk": pos_blk, "pos_set": pos_set,
            "pos_srv": pos_srv, "pos_rec": pos_rec, "pos_dig": pos_dig,
            "errors_total": errors_total,
            "raw_gis_plus": raw_gis_plus,
            "GIS_Plus":     gis_plus,
            "ContextMissing": ctx_missing,
            "pos_group":     pg or "",
        })

    enriched = merged.apply(compute, axis=1)
    out = pd.concat([
        merged[["Season", "ContestID", "Date", "Team", "Conference",
                "Opponent Team", "Opponent Conference", "Location",
                "Player", "P", "S",
                "Kills", "Errors", "TotalAttacks",
                "Assists", "Aces", "SErr", "ServeAtt",
                "Digs", "RetAtt", "RErr",
                "BlockSolos", "BlockAssists", "BErr", "BHE",
                "SetErr", "SetAtt",
                "OpponentRPI", "OpponentModifier"]],
        enriched,
    ], axis=1)

    float_cols = [c for c in out.columns
                  if c.startswith(("m_", "pos_")) and c != "pos_group"
                  or c in ("OpponentRPI", "OpponentModifier", "HitPct",
                           "errors_total", "raw_gis_plus", "GIS", "GIS_Plus")]
    for c in float_cols:
        out[c] = out[c].astype(float).round(4)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out.to_csv(out_path, index=False)

    elapsed = time.time() - t0
    print(f"[gisv2 {year}] done in {elapsed:.0f}s  ·  wrote {out_path}  "
          f"({out_path.stat().st_size / (1024 * 1024):.1f} MB)")
    return out_path


def concat_to_observations(years: list[int]) -> None:
    SHIPPED_PATH = DATA_DIR / "gis_plus_observations.csv"
    FULL_LOCAL_PATH = Path("scripts/gis_plus_observations_full_local.csv")

    print("[gisv2] concatenating per-year CSVs …")
    frames = []
    for y in years:
        p = Path(OUT_TEMPLATE.format(year=y))
        if not p.exists():
            print(f"[gisv2] WARN: {p} missing, skipping year {y}", file=sys.stderr)
            continue
        frames.append(pd.read_csv(p))
    if not frames:
        print("[gisv2] no per-year CSVs found, skipping concat", file=sys.stderr)
        return

    combined = pd.concat(frames, ignore_index=True)
    print(f"[gisv2] combined: {len(combined):,} rows across {len(frames)} years")

    full_local_cols = [
        "Season", "ContestID", "Date", "Team", "Conference",
        "Opponent Team", "Opponent Conference", "Location",
        "Player", "P", "S",
        "Kills", "Errors", "TotalAttacks", "HitPct",
        "Assists", "Aces", "SErr", "Digs", "RetAtt", "RErr",
        "BlockSolos", "BlockAssists", "BErr", "BHE",
        "SetErr", "SetAtt", "ServeAtt",
        "Passes", "GIS",
        "OpponentRPI", "OpponentModifier",
        "GIS_Plus", "ContextMissing",
    ]
    FULL_LOCAL_PATH.parent.mkdir(parents=True, exist_ok=True)
    combined[full_local_cols].to_csv(FULL_LOCAL_PATH, index=False)
    print(f"[gisv2] wrote {FULL_LOCAL_PATH}  "
          f"({FULL_LOCAL_PATH.stat().st_size / (1024 * 1024):.1f} MB)")

    shipped_cols = ["Season", "Date", "Team", "Player", "GIS", "GIS_Plus"]
    combined[shipped_cols].to_csv(SHIPPED_PATH, index=False)
    print(f"[gisv2] wrote {SHIPPED_PATH}  "
          f"({SHIPPED_PATH.stat().st_size / (1024 * 1024):.1f} MB)")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--year", required=True, help="Single year or 'all'")
    args = ap.parse_args()

    print("[gisv2] loading RPI …")
    rpi = load_rpi(RPI_PATH)
    print("[gisv2] loading baselines …")
    bl = json.loads(BL_PATH.read_text(encoding="utf-8"))

    years = [2022, 2023, 2024, 2025, 2026] if args.year == "all" else [int(args.year)]
    for y in years:
        build_year(y, rpi, bl)

    all_years = [2022, 2023, 2024, 2025, 2026]
    concat_to_observations(all_years)


if __name__ == "__main__":
    main()
