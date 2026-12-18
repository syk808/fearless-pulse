"""Command-line entry point for FearlessPulse (PyCharm / terminal coaching workflow)."""

from __future__ import annotations

import argparse
import json
from dataclasses import asdict
from pathlib import Path
from typing import List, Optional

from .draft_engine import DraftEngine, DraftState
from .grid_scouting import GridScoutingAnalyzer, parse_grid_series_payload


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        prog="fearless-pulse",
        description="Pro LoL Fearless Draft Simulator, Bayesian Win-Probability & GRID Macro Scouting CLI",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    scout_p = sub.add_parser("scout", help="Aggregate macro scouting KPIs from a GRID Series State JSON file")
    scout_p.add_argument("--input", type=Path, default=None, help="Path to GRID JSON file (defaults to benchmark sample)")

    eval_p = sub.add_parser("evaluate", help="Evaluate Blue vs Red draft win probability breakdown")
    eval_p.add_argument("--blue", required=True, help="Comma-separated Blue champion IDs (e.g. Rumble,Vi,Ahri,Kaisa,Rell)")
    eval_p.add_argument("--red", required=True, help="Comma-separated Red champion IDs")

    rec_p = sub.add_parser("recommend", help="Recommend Top-K next picks/bans under Fearless lockouts")
    rec_p.add_argument("--locked", default="", help="Comma-separated Fearless-locked champion IDs from prior games")
    rec_p.add_argument("--steps", default="", help="Comma-separated champion IDs applied in official 20-step order")
    rec_p.add_argument("--top-k", type=int, default=5)

    args = parser.parse_args(argv)
    engine = DraftEngine()

    if args.cmd == "scout":
        if args.input is not None:
            payload = json.loads(args.input.read_text(encoding="utf-8"))
            series = parse_grid_series_payload(payload)
        else:
            series = GridScoutingAnalyzer.load_sample_series()
        reports = [asdict(r) for r in GridScoutingAnalyzer.summarize_teams(series)]
        print(json.dumps(reports, indent=2))
        return 0

    if args.cmd == "evaluate":
        blue = [x.strip() for x in args.blue.split(",") if x.strip()]
        red = [x.strip() for x in args.red.split(",") if x.strip()]
        res = engine.evaluate_draft(blue, red)
        print(json.dumps(asdict(res), indent=2))
        return 0

    if args.cmd == "recommend":
        locked = [x.strip() for x in args.locked.split(",") if x.strip()]
        state = DraftState(fearless_locked=locked)
        steps = [x.strip() for x in args.steps.split(",") if x.strip()]
        for cid in steps:
            state = engine.apply_action(state, cid)
        recs = [asdict(r) for r in engine.recommend_next(state, top_k=args.top_k)]
        print(json.dumps({"nextTurn": state.next_turn, "recommendations": recs}, indent=2))
        return 0

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
