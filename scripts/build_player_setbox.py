"""
build_player_setbox.py — per-player, per-game, per-set box-score
aggregate. Powers the set-level toggle in the Games tool so the view
can be sliced to any subset of sets ("Starck in sets 1 and 4").

Reads the per-touch Parquet (output of aggregate_pbp_touches.py) and
emits the full box-score line per (player, school, contest_id, set_num).

Stat mapping (reconstructed from touch rows + rally terminals):

  k   kills            — ATTACK touch where rally_terminal_type == KILL
                         AND rally_winner_side == this player's team
  e   attack errors    — ATTACK touch terminal = ATTACK_ERROR, OR
                         BLOCK terminal where the other team won
  ta  total attacks    — count of ATTACK touches by this player
  a   assists          — SET touch where next touch is a same-team
                         ATTACK that terminated in a KILL. Same rule
                         as build_set_quality.py's GREAT bucket.
  bs  block solos      — BLOCK_TOUCH on a BLOCK_KILL rally where this
                         team recorded exactly 1 BLOCK_TOUCH row
  ba  block assists    — same, but team recorded 2+ BLOCK_TOUCH rows
                         on that rally (multi-blocker stuff)
  be  blocking errors  — BLOCK_ERROR terminal attributed to the rally
                         terminal player
  bhe ball-handling    — BHE terminal attributed to rally_terminal_player
  d   digs             — DIG action touch by this player
  re  reception errors — RECEPTION_ERROR terminal attributed to the
                         rally terminal player
  ra  reception atts   — count of RECEPTION touches by this player
  sa  service aces     — SERVE touch where rally_terminal_type == ACE
                         AND rally_winner_side == this player's team
  se  service errors   — SERVE touch with SERVICE_ERROR terminal
  ste set errors       — SET_ERROR terminal attributed to
                         rally_terminal_player (tracked separately from
                         `a`/attempts because the SET touch didn't
                         produce a non-terminal SET row)

Output schema (JSON, compact arrays):
  {
    "<contest_id>": {
      "<set_num>": {
        "<player_key>|<school_key>": [
           k, e, ta, a, bs, ba, be, bhe, d, re, ra, sa, se, ste
        ]
      }
    }
  }

Entries only include (player, game, set) combos with ≥1 non-zero stat.

Usage:
  py -X utf8 scripts/build_player_setbox.py --year 2026
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from collections import defaultdict
from pathlib import Path

import pandas as pd

PARQUET_TEMPLATE = "scripts/.pbp-build/wvb_pbp_touches_{year}.parquet"
OUT_TEMPLATE     = "public/data/wvb_player_setbox_{year}.json"

# Column order baked into the output array. MUST match the frontend
# decoder in GameReport.jsx — change in both places if you add a stat.
STAT_ORDER = [
    "k", "e", "ta", "a", "bs", "ba", "be", "bhe",
    "d", "re", "ra", "sa", "se", "ste",
]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--year", type=int, required=True)
    args = ap.parse_args()
    year = args.year

    parquet_path = Path(PARQUET_TEMPLATE.format(year=year))
    out_path     = Path(OUT_TEMPLATE.format(year=year))
    if not parquet_path.exists():
        print(f"ERROR: {parquet_path} not found.", file=sys.stderr)
        sys.exit(1)

    t0 = time.time()
    print(f"[setbox] loading {parquet_path}")
    df = pd.read_parquet(parquet_path)
    print(f"[setbox] {len(df):,} touch rows across {df['contest_id'].nunique():,} games")

    # Shared identity columns.
    df["school"] = df["home_team"].where(df["team"] == "home", df["away_team"])
    df["player_key"] = df["player"].astype("string").str.lower().str.strip()
    df["school_key"] = df["school"].astype("string").str.lower().str.strip()
    df["term_player_key"] = df["rally_terminal_player"].astype("string").str.lower().str.strip()
    # School of the rally-terminal player — needed because terminal
    # errors attribute by the player who committed them, which is on
    # the terminal team (which may be either side).
    df["term_school"] = df["home_team"].where(
        df["rally_terminal_team"] == "home", df["away_team"]
    )
    df["term_school_key"] = df["term_school"].astype("string").str.lower().str.strip()

    # Index of every (player, game, set) that will hold stats.
    agg = defaultdict(lambda: defaultdict(lambda: defaultdict(lambda: [0] * len(STAT_ORDER))))

    def bump(cid, sn, pk, sk, stat, n=1):
        if not pk or not sk or pd.isna(pk) or pd.isna(sk):
            return
        if pd.isna(cid) or pd.isna(sn):
            return
        agg[int(cid)][int(sn)][f"{pk}|{sk}"][STAT_ORDER.index(stat)] += int(n)

    # ── ATTACK slice ──────────────────────────────────────────────────
    # A non-terminal attack in the middle of a long rally is an attempt
    # (TA) but not a kill or error — the box score credits whoever's
    # swing actually ended the rally. is_terminal_touch gates both.
    print("[setbox] attacks …")
    atks = df[df["action"] == "ATTACK"].copy()
    atks["is_terminal"] = (
        atks["touch_idx"] == (atks["rally_total_touches"].fillna(0).astype(int) - 1)
    )
    for row in atks[["contest_id", "set_num", "player_key", "school_key",
                     "team", "rally_terminal_type", "rally_winner_side",
                     "is_terminal"]].itertuples(index=False):
        bump(row.contest_id, row.set_num, row.player_key, row.school_key, "ta")
        if not row.is_terminal:
            continue
        if row.rally_terminal_type == "KILL" and row.rally_winner_side == row.team:
            bump(row.contest_id, row.set_num, row.player_key, row.school_key, "k")
        elif row.rally_terminal_type == "ATTACK_ERROR":
            bump(row.contest_id, row.set_num, row.player_key, row.school_key, "e")
        elif row.rally_terminal_type == "BLOCK" and row.rally_winner_side != row.team:
            # Hitter attacked into a block → charged as an attack error
            # in NCAA convention.
            bump(row.contest_id, row.set_num, row.player_key, row.school_key, "e")

    # ── SET slice (assists only — terminal errors handled below) ─────
    print("[setbox] sets …")
    sets = df[df["action"] == "SET"].copy()
    # Assist: next touch is same-team ATTACK, the attack is terminal,
    # and the terminal is a KILL by us. Requires the attack-was-last
    # check so a SET → ATTACK → DIG → ... → KILL rally doesn't credit
    # the first setter with every eventual kill downstream.
    last_touch_idx = sets["rally_total_touches"].fillna(0).astype(int) - 1
    attack_idx     = sets["touch_idx"] + 1
    is_assist = (
        (sets["next_action"] == "ATTACK")
        & (sets["next_team"] == sets["team"])
        & (attack_idx == last_touch_idx)
        & (sets["rally_terminal_type"] == "KILL")
        & (sets["rally_winner_side"] == sets["team"])
    )
    assist_rows = sets[is_assist]
    for row in assist_rows[["contest_id", "set_num", "player_key", "school_key"]].itertuples(index=False):
        bump(row.contest_id, row.set_num, row.player_key, row.school_key, "a")

    # ── BLOCK slice ───────────────────────────────────────────────────
    # Rule (matches NCAA box-score convention):
    #   - BLOCK_KILL terminal + my team won it:
    #       count BLOCK_TOUCH rows my team has in that rally. 1 → SOLO
    #       for me; ≥2 → ASSIST for me.
    #   - BLOCK_ERROR terminal → BE charged to rally_terminal_player.
    print("[setbox] blocks …")
    blocks = df[df["action"] == "BLOCK_TOUCH"].copy()
    bk = blocks[(blocks["rally_terminal_type"] == "BLOCK_KILL")
                & (blocks["rally_winner_side"] == blocks["team"])]
    bk["team_touch_count"] = bk.groupby(
        ["contest_id", "rally_id", "team"]
    )["touch_idx"].transform("nunique")
    for row in bk[["contest_id", "set_num", "player_key", "school_key",
                   "team_touch_count"]].itertuples(index=False):
        stat = "bs" if row.team_touch_count == 1 else "ba"
        bump(row.contest_id, row.set_num, row.player_key, row.school_key, stat)

    # BLOCK_ERROR terminals (deduped by rally).
    be_terminals = df[df["rally_terminal_type"] == "BLOCK_ERROR"] \
        .drop_duplicates(["contest_id", "rally_id"])
    for row in be_terminals[["contest_id", "set_num", "term_player_key", "term_school_key"]].itertuples(index=False):
        bump(row.contest_id, row.set_num, row.term_player_key, row.term_school_key, "be")

    # ── DIG slice + reception errors ──────────────────────────────────
    print("[setbox] digs …")
    digs = df[df["action"] == "DIG"]
    for row in digs[["contest_id", "set_num", "player_key", "school_key"]].itertuples(index=False):
        bump(row.contest_id, row.set_num, row.player_key, row.school_key, "d")

    # Reception attempts + errors.
    print("[setbox] receptions …")
    recs = df[df["action"] == "RECEPTION"]
    for row in recs[["contest_id", "set_num", "player_key", "school_key"]].itertuples(index=False):
        bump(row.contest_id, row.set_num, row.player_key, row.school_key, "ra")
    rec_err = df[df["rally_terminal_type"] == "RECEPTION_ERROR"] \
        .drop_duplicates(["contest_id", "rally_id"])
    for row in rec_err[["contest_id", "set_num", "term_player_key", "term_school_key"]].itertuples(index=False):
        bump(row.contest_id, row.set_num, row.term_player_key, row.term_school_key, "re")

    # ── SERVE slice ───────────────────────────────────────────────────
    print("[setbox] serves …")
    serves = df[df["action"] == "SERVE"]
    for row in serves[["contest_id", "set_num", "player_key", "school_key",
                       "team", "rally_terminal_type", "rally_winner_side"]].itertuples(index=False):
        if row.rally_terminal_type == "ACE" and row.rally_winner_side == row.team:
            bump(row.contest_id, row.set_num, row.player_key, row.school_key, "sa")
        elif row.rally_terminal_type == "SERVICE_ERROR":
            bump(row.contest_id, row.set_num, row.player_key, row.school_key, "se")

    # ── Terminal-only errors (SET_ERROR, BHE) ─────────────────────────
    print("[setbox] set errors / BHE …")
    set_err = df[df["rally_terminal_type"] == "SET_ERROR"] \
        .drop_duplicates(["contest_id", "rally_id"])
    for row in set_err[["contest_id", "set_num", "term_player_key", "term_school_key"]].itertuples(index=False):
        bump(row.contest_id, row.set_num, row.term_player_key, row.term_school_key, "ste")

    bhe = df[df["rally_terminal_type"] == "BHE"] \
        .drop_duplicates(["contest_id", "rally_id"])
    for row in bhe[["contest_id", "set_num", "term_player_key", "term_school_key"]].itertuples(index=False):
        bump(row.contest_id, row.set_num, row.term_player_key, row.term_school_key, "bhe")

    # ── Serialize ─────────────────────────────────────────────────────
    print("[setbox] assembling output …")
    out = {}
    n_entries = 0
    for cid, set_d in agg.items():
        out_cid = {}
        for sn, pl_d in set_d.items():
            out_sn = {}
            for pk, arr in pl_d.items():
                # Keep only entries with ≥1 non-zero stat.
                if any(v != 0 for v in arr):
                    out_sn[pk] = arr
                    n_entries += 1
            if out_sn:
                out_cid[str(sn)] = out_sn
        if out_cid:
            out[str(cid)] = out_cid

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))

    elapsed = time.time() - t0
    size_mb = out_path.stat().st_size / (1024 * 1024)
    print()
    print(f"[setbox] done in {elapsed:.0f}s")
    print(f"[setbox] wrote {out_path}  ({size_mb:.1f} MB)")
    print(f"[setbox] {len(out):,} games · {n_entries:,} (player,game,set) entries")


if __name__ == "__main__":
    main()
