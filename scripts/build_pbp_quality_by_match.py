"""
build_pbp_quality_by_match.py — per-match + per-set touch-quality
aggregate. Powers the Games-tool updates (SRV+, hitting-% off a
setter's sets, per-set toggle) without re-reading the 4.6M-row
PBP parquet in the browser.

Groups by (player, school, contest_id, set_num) and emits per-category
counters so the frontend can aggregate across sets for per-game views,
or read individual sets for the set-level toggle.

Categories (each independent; a player only shows up in a category
if they recorded ≥1 touch of that type in that set):

  srv (serve)      — 5-way classification by rally resolution, same
                     rules as build_serve_quality.py:
                       ACE   — rally terminates with our ace
                       GREAT — we win by the 3rd touch after reception
                       GOOD  — rally extends past 3rd touch
                       BAD   — they win by the 3rd touch
                       ERROR — service error
                     Emitted as [total, ace, great, good, bad, error]

  rcv (receive)    — 4-way quality on each RECEPTION touch:
                       GREAT — setter gets 2nd touch AND hitter kills
                               on the 3rd
                       GOOD  — setter gets 2nd touch, rally continues
                       BAD   — non-setter on 2nd OR 3rd-touch attack
                               blocked/errored
                       ERROR — reception error (free point to them)
                     Emitted as [total, great, good, bad, error]

  atk (attack)     — attempts (ATTACK touches), kills (rally terminated
                     by our kill on this touch), errors (we lost the
                     rally on this touch).
                     Emitted as [attempts, kills, errors]

  set (setting)    — attempts (SET touches), assists (next action is
                     an ATTACK by us AND that ATTACK was a kill),
                     errors (we lost the rally on this SET touch).
                     Emitted as [attempts, assists, errors]

  hos (hit-off-set) — attack outcomes following THIS player's SET
                     touches. For every SET this player had whose next
                     touch was an ATTACK by their own team, counts
                     attempts / kills / errors of that follow-up attack.
                     Powers "hitting-% off this setter's sets" in the
                     Games tool. Emitted as [attempts, kills, errors].

  dig (dig)        — 3-way quality on each DIG touch (same rules as
                     build_dig_quality.py, broader GREAT definition):
                       GREAT — kill by us within the next two touches
                               (direct-attack kill on 2nd touch OR
                               setter-on-2nd + attacker-kill on 3rd)
                       GOOD  — setter on 2nd + our attack on 3rd that
                               didn't terminate the rally
                       BAD   — no setter on 2nd, no attack on 3rd, or
                               attack errored / got stuffed
                     Emitted as [total, great, good, bad].

Output schema (JSON):
  {
    "<contest_id>": {
      "<set_num>": {
        "<player_key>|<school_key>": {
          "srv": [total, ace, great, good, bad, error],
          "rcv": [total, great, good, bad, error],
          "atk": [attempts, kills, errors],
          "set": [attempts, assists, errors],
          "hos": [attempts, kills, errors],
          "dig": [total, great, good, bad]
        }
      }
    }
  }

Entries only include categories with ≥1 touch for that player-set.

Usage:
  py -X utf8 scripts/build_pbp_quality_by_match.py --year 2026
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
OUT_TEMPLATE     = "public/data/wvb_pbp_quality_by_match_{year}.json"


def _classify_serves(df: pd.DataFrame) -> pd.Series:
    rally_term   = df["rally_terminal_type"]
    server_team  = df["team"]
    rally_winner = df["rally_winner_side"]
    N = (df["rally_total_touches"].fillna(0).astype(int) - 2).clip(lower=0)

    quality = pd.Series("bad", index=df.index, dtype=object)
    is_ace = (rally_term == "ACE") & (rally_winner == server_team)
    is_err = (rally_term == "SERVICE_ERROR")
    we_won = (rally_winner == server_team)
    early  = N <= 2
    extended = N >= 3

    is_normal = ~is_ace & ~is_err
    quality[is_normal & early & we_won]  = "great"
    quality[is_normal & early & ~we_won] = "bad"
    quality[is_normal & extended]        = "good"
    quality[is_ace]                      = "ace"
    quality[is_err]                      = "error"
    return quality


def _classify_receptions(df: pd.DataFrame) -> pd.Series:
    """Per-reception quality using next_action. GREAT needs a 3-touch
    look-ahead; we approximate with: rally_total_touches >= 3, we won,
    terminal was ATTACK by us (hitter kill on 3rd). Everything with a
    setter on the 2nd touch but no kill on the 3rd is GOOD. Non-setter
    2nd or we-lost-by-3rd is BAD. Reception error is ERROR.
    """
    next_action = df["next_action"]
    next_team   = df["next_team"]
    rally_term  = df["rally_terminal_type"]
    rally_win   = df["rally_winner_side"]
    rec_team    = df["team"]
    N = df["rally_total_touches"].fillna(0).astype(int)

    quality = pd.Series("bad", index=df.index, dtype=object)

    is_error = (rally_term == "RECEPTION_ERROR") | (rally_term == "RECEPTION")
    setter_on_2nd = (next_action == "SET") & (next_team == rec_team)
    hitter_killed_on_3rd = (
        setter_on_2nd
        & (N >= 3)
        & (rally_win == rec_team)
        & (rally_term == "KILL")
    )

    quality[setter_on_2nd]           = "good"
    quality[hitter_killed_on_3rd]    = "great"
    quality[~setter_on_2nd]          = "bad"
    quality[is_error]                = "error"
    return quality


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--year", type=int, required=True)
    args = ap.parse_args()
    year = args.year

    parquet_path = Path(PARQUET_TEMPLATE.format(year=year))
    out_path     = Path(OUT_TEMPLATE.format(year=year))
    if not parquet_path.exists():
        print(f"ERROR: {parquet_path} not found. Run aggregate_pbp_touches.py first.",
              file=sys.stderr)
        sys.exit(1)

    t0 = time.time()
    print(f"[pbpqm] loading {parquet_path}")
    df = pd.read_parquet(parquet_path)
    print(f"[pbpqm] {len(df):,} touch rows across {df['contest_id'].nunique():,} games")

    # Shared columns on the touch frame.
    df["school"] = df["home_team"].where(df["team"] == "home", df["away_team"])
    df["player_key"] = df["player"].astype("string").str.lower().str.strip()
    df["school_key"] = df["school"].astype("string").str.lower().str.strip()
    df = df.dropna(subset=["player_key", "school_key"])
    df = df[(df["player_key"] != "") & (df["school_key"] != "")]

    # ── SERVE ─────────────────────────────────────────────────────────
    print("[pbpqm] classifying serves …")
    serves = df[df["action"] == "SERVE"].copy()
    serves["q"] = _classify_serves(serves)
    serve_grp = (
        serves.groupby(["contest_id", "set_num", "player_key", "school_key"])["q"]
        .value_counts().unstack(fill_value=0)
    )
    for c in ("ace", "great", "good", "bad", "error"):
        if c not in serve_grp.columns:
            serve_grp[c] = 0
    serve_grp["total"] = serve_grp[["ace", "great", "good", "bad", "error"]].sum(axis=1)
    print(f"[pbpqm]   {len(serve_grp):,} serve (player,game,set) entries")

    # ── RECEIVE ───────────────────────────────────────────────────────
    print("[pbpqm] classifying receptions …")
    recs = df[df["action"] == "RECEPTION"].copy()
    recs["q"] = _classify_receptions(recs)
    rec_grp = (
        recs.groupby(["contest_id", "set_num", "player_key", "school_key"])["q"]
        .value_counts().unstack(fill_value=0)
    )
    for c in ("great", "good", "bad", "error"):
        if c not in rec_grp.columns:
            rec_grp[c] = 0
    rec_grp["total"] = rec_grp[["great", "good", "bad", "error"]].sum(axis=1)
    print(f"[pbpqm]   {len(rec_grp):,} reception (player,game,set) entries")

    # ── ATTACK ────────────────────────────────────────────────────────
    # Per-touch is_kill / is_error must check that THIS attack was the
    # rally's terminal touch — otherwise every non-terminal attack in
    # a long rally (multi-attack rallies get dug up and swing again)
    # gets double-credited with the rally's eventual KILL/ERROR. Box
    # scores credit the one attack that actually ended the rally.
    print("[pbpqm] classifying attacks …")
    atks = df[df["action"] == "ATTACK"].copy()
    _atk_is_terminal_touch = (
        atks["touch_idx"] == (atks["rally_total_touches"].fillna(0).astype(int) - 1)
    )
    atks["is_kill"]  = _atk_is_terminal_touch & (atks["rally_terminal_type"] == "KILL") & (atks["rally_winner_side"] == atks["team"])
    atks["is_error"] = _atk_is_terminal_touch & (
        (atks["rally_terminal_type"] == "ATTACK_ERROR")
        | ((atks["rally_terminal_type"] == "BLOCK") & (atks["rally_winner_side"] != atks["team"]))
    )
    atk_grp = atks.groupby(["contest_id", "set_num", "player_key", "school_key"]).agg(
        attempts=("is_kill", "size"),
        kills=("is_kill", "sum"),
        errors=("is_error", "sum"),
    )
    print(f"[pbpqm]   {len(atk_grp):,} attack (player,game,set) entries")

    # ── SET (assist = next action is ATTACK by us AND it was a kill) ──
    print("[pbpqm] classifying sets …")
    sets = df[df["action"] == "SET"].copy()
    # An assist: the next touch IS the terminal AND is our ATTACK AND
    # the terminal is a KILL. The "attack was last" check prevents
    # SET → ATTACK → DIG → ... → KILL rallies from crediting the first
    # setter for every eventual kill downstream.
    _set_last_idx   = sets["rally_total_touches"].fillna(0).astype(int) - 1
    _set_attack_idx = sets["touch_idx"] + 1
    _set_attack_was_last = (_set_attack_idx == _set_last_idx)
    sets["is_assist"] = (
        (sets["next_action"] == "ATTACK")
        & (sets["next_team"] == sets["team"])
        & _set_attack_was_last
        & (sets["rally_terminal_type"] == "KILL")
        & (sets["rally_winner_side"] == sets["team"])
    )
    sets["is_error"] = (
        (sets["rally_terminal_type"] == "SET_ERROR")
        | (sets["rally_terminal_type"] == "BALL_HANDLING_ERROR")
    )
    set_grp = sets.groupby(["contest_id", "set_num", "player_key", "school_key"]).agg(
        attempts=("is_assist", "size"),
        assists=("is_assist", "sum"),
        errors=("is_error", "sum"),
    )
    print(f"[pbpqm]   {len(set_grp):,} set (player,game,set) entries")

    # ── HOS (hitting off setter's sets) ───────────────────────────────
    # For every SET touch whose next touch is an ATTACK by the same
    # team, credit the attack's kill/error back to the setter. Uses
    # terminal-touch-safe per-ATTACK is_kill / is_error flags so
    # mid-rally non-terminal attacks don't inflate the counts.
    print("[pbpqm] classifying hit-off-set …")
    atk_full = df[df["action"] == "ATTACK"][[
        "contest_id", "rally_id", "touch_idx", "team",
        "rally_terminal_type", "rally_winner_side", "rally_total_touches",
    ]].copy()
    _af_last_idx = atk_full["rally_total_touches"].fillna(0).astype(int) - 1
    _af_is_terminal = (atk_full["touch_idx"] == _af_last_idx)
    atk_full["is_kill_on_touch"] = _af_is_terminal & (
        (atk_full["rally_terminal_type"] == "KILL")
        & (atk_full["rally_winner_side"] == atk_full["team"])
    )
    atk_full["is_error_on_touch"] = _af_is_terminal & (
        (atk_full["rally_terminal_type"] == "ATTACK_ERROR")
        | ((atk_full["rally_terminal_type"] == "BLOCK") & (atk_full["rally_winner_side"] != atk_full["team"]))
    )
    atk_lookup = atk_full[[
        "contest_id", "rally_id", "touch_idx", "is_kill_on_touch", "is_error_on_touch",
    ]].rename(columns={"touch_idx": "next_touch_idx"})

    hos_candidates = sets[
        (sets["next_action"] == "ATTACK") & (sets["next_team"] == sets["team"])
    ].copy()
    hos_candidates["next_touch_idx"] = hos_candidates["touch_idx"] + 1
    hos_joined = hos_candidates.merge(
        atk_lookup, on=["contest_id", "rally_id", "next_touch_idx"], how="left",
    )
    hos_joined["is_kill_on_touch"]  = hos_joined["is_kill_on_touch"].fillna(False)
    hos_joined["is_error_on_touch"] = hos_joined["is_error_on_touch"].fillna(False)
    hos_grp = hos_joined.groupby(["contest_id", "set_num", "player_key", "school_key"]).agg(
        attempts=("is_kill_on_touch", "size"),
        kills=("is_kill_on_touch", "sum"),
        errors=("is_error_on_touch", "sum"),
    )
    print(f"[pbpqm]   {len(hos_grp):,} hit-off-set (player,game,set) entries")

    # ── DIG ───────────────────────────────────────────────────────────
    # Mirrors build_dig_quality.py's classification (broader GREAT:
    # kill-within-2-touches, direct + transition). Identifies each
    # match's setters (top 1–2 by SET touches, ≥5 sets) then self-joins
    # the digs to the 2nd and 3rd touches of the rally.
    print("[pbpqm] classifying digs …")
    _sets_for_setters = df[df["action"] == "SET"][["contest_id", "team", "player"]]
    setter_counts = (
        _sets_for_setters.groupby(["contest_id", "team", "player"])
        .size().reset_index(name="set_count")
    )
    setter_counts = setter_counts[setter_counts["set_count"] >= 5]
    setter_top = (
        setter_counts.sort_values("set_count", ascending=False)
        .groupby(["contest_id", "team"]).head(2).copy()
    )
    setter_top["_is_setter"] = True

    _dig_keep = ["contest_id", "set_num", "rally_id", "touch_idx", "team", "action", "player"]
    _second = df[_dig_keep].rename(columns={
        "touch_idx": "_t2", "team": "second_team",
        "action": "second_action", "player": "second_player",
    })
    _third = df[_dig_keep].rename(columns={
        "touch_idx": "_t3", "team": "third_team",
        "action": "third_action", "player": "third_player",
    })
    digs = df[df["action"] == "DIG"].copy()
    digs["_t2"] = digs["touch_idx"] + 1
    digs["_t3"] = digs["touch_idx"] + 2
    dmerged = digs.merge(_second, on=["contest_id", "set_num", "rally_id", "_t2"], how="left")
    dmerged = dmerged.merge(_third,  on=["contest_id", "set_num", "rally_id", "_t3"], how="left")
    dmerged = dmerged.merge(
        setter_top[["contest_id", "team", "player", "_is_setter"]].rename(
            columns={"player": "second_player"}),
        on=["contest_id", "team", "second_player"], how="left",
    )
    dmerged["_is_setter"] = dmerged["_is_setter"].fillna(False).astype(bool)

    _dig_last_idx    = dmerged["rally_total_touches"].fillna(0).astype(int) - 1
    _dig_rally_us    = dmerged["rally_winner_side"] == dmerged["team"]
    _dig_terminal    = dmerged["rally_terminal_type"]
    _dig_setter_2nd  = (
        (dmerged["second_action"] == "SET")
        & (dmerged["second_team"] == dmerged["team"])
        & dmerged["_is_setter"]
    )
    _dig_2nd_our_atk = (
        (dmerged["second_action"] == "ATTACK") & (dmerged["second_team"] == dmerged["team"])
    )
    _dig_2nd_terminal = (dmerged["_t2"] == _dig_last_idx)
    _dig_direct_kill = (
        _dig_2nd_our_atk & _dig_2nd_terminal
        & _dig_rally_us & (_dig_terminal == "KILL")
    )
    _dig_3rd_our_atk = (
        (dmerged["third_action"] == "ATTACK") & (dmerged["third_team"] == dmerged["team"])
    )
    _dig_3rd_terminal = (dmerged["_t3"] == _dig_last_idx)
    _dig_trans_kill = (
        _dig_setter_2nd & _dig_3rd_our_atk & _dig_3rd_terminal
        & _dig_rally_us & (_dig_terminal == "KILL")
    )
    _dig_good = _dig_setter_2nd & _dig_3rd_our_atk & ~_dig_3rd_terminal

    _dq = pd.Series("bad", index=dmerged.index, dtype=object)
    _dq[_dig_good]        = "good"
    _dq[_dig_direct_kill] = "great"
    _dq[_dig_trans_kill]  = "great"
    dmerged["q"] = _dq
    dig_grp = (
        dmerged.groupby(["contest_id", "set_num", "player_key", "school_key"])["q"]
        .value_counts().unstack(fill_value=0)
    )
    for c in ("great", "good", "bad"):
        if c not in dig_grp.columns:
            dig_grp[c] = 0
    dig_grp["total"] = dig_grp[["great", "good", "bad"]].sum(axis=1)
    print(f"[pbpqm]   {len(dig_grp):,} dig (player,game,set) entries")

    # ── Assemble nested JSON ──────────────────────────────────────────
    print("[pbpqm] assembling output …")
    # out[contest_id][set_num][player_key|school_key] = { srv, rcv, atk, set }
    out: dict = defaultdict(lambda: defaultdict(dict))

    def add(df_grp, cat_key, build_arr):
        for idx, row in df_grp.iterrows():
            cid, sn, pk, sk = idx
            key = f"{pk}|{sk}"
            cid_s = str(int(cid))
            sn_s  = str(int(sn))
            entry = out[cid_s][sn_s].setdefault(key, {})
            entry[cat_key] = build_arr(row)

    add(serve_grp, "srv", lambda r: [int(r["total"]), int(r["ace"]), int(r["great"]),
                                      int(r["good"]), int(r["bad"]), int(r["error"])])
    add(rec_grp,   "rcv", lambda r: [int(r["total"]), int(r["great"]), int(r["good"]),
                                      int(r["bad"]), int(r["error"])])
    add(atk_grp,   "atk", lambda r: [int(r["attempts"]), int(r["kills"]), int(r["errors"])])
    add(set_grp,   "set", lambda r: [int(r["attempts"]), int(r["assists"]), int(r["errors"])])
    add(hos_grp,   "hos", lambda r: [int(r["attempts"]), int(r["kills"]), int(r["errors"])])
    add(dig_grp,   "dig", lambda r: [int(r["total"]), int(r["great"]), int(r["good"]), int(r["bad"])])

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("w", encoding="utf-8") as f:
        json.dump(out, f, separators=(",", ":"))

    elapsed = time.time() - t0
    size_mb = out_path.stat().st_size / (1024 * 1024)
    n_games   = len(out)
    n_entries = sum(len(sd) for cd in out.values() for sd in cd.values())
    print()
    print(f"[pbpqm] done in {elapsed:.0f}s")
    print(f"[pbpqm] wrote {out_path}  ({size_mb:.1f} MB)")
    print(f"[pbpqm] {n_games:,} games · {n_entries:,} (player,game,set) entries")


if __name__ == "__main__":
    main()
