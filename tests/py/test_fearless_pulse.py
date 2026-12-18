"""Deterministic unit & CLI tests for the FearlessPulse Python quantitative engine."""

from __future__ import annotations

import json
import unittest
from pathlib import Path

from fearless_pulse.cli import main as cli_main
from fearless_pulse.draft_engine import PRO_DRAFT_SEQUENCE, DraftEngine, DraftState
from fearless_pulse.grid_scouting import GridScoutingAnalyzer, parse_grid_series_payload

ROOT = Path(__file__).resolve().parent.parent.parent


class FearlessPulsePythonTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = DraftEngine()

    def test_01_catalog_and_sample_grid_integrity(self) -> None:
        self.assertEqual(len(self.engine.champions), 40)
        for s in self.engine.synergies:
            self.assertIn(s.a, self.engine.champions)
            self.assertIn(s.b, self.engine.champions)
        for c in self.engine.counters:
            self.assertIn(c.winner, self.engine.champions)
            self.assertIn(c.loser, self.engine.champions)

        series = GridScoutingAnalyzer.load_sample_series()
        self.assertEqual(len(series), 3)
        for s in series:
            series_picks = set()
            for g in s["games"]:
                bans = set(g["teams"][0]["bans"]) | set(g["teams"][1]["bans"])
                picks = {p["championId"] for t in g["teams"] for p in t["players"]}
                self.assertEqual(len(picks), 10, f"Game {g['id']} must have 10 unique picks")
                self.assertEqual(bans & picks, set(), f"Game {g['id']} banned and picked same champion")
                # Fearless legality: no champion picked in an earlier game of the same series repeats
                self.assertEqual(series_picks & picks, set(), f"Fearless violation in {s['id']} {g['id']}")
                series_picks |= picks

    def test_02_full_20_step_draft_and_fearless_lockout_game2(self) -> None:
        state = DraftState(series_format="Bo5", blue_team="Cloud9 Benchmark", red_team="Apex Tempo")
        for _ in range(len(PRO_DRAFT_SEQUENCE)):
            recs = self.engine.recommend_next(state, top_k=1)
            self.assertTrue(recs)
            state = self.engine.apply_action(state, recs[0].champion_id)

        self.assertTrue(state.is_complete)
        self.assertEqual(len(state.blue_bans), 5)
        self.assertEqual(len(state.red_bans), 5)
        self.assertEqual(len(state.blue_picks), 5)
        self.assertEqual(len(state.red_picks), 5)

        game2 = self.engine.advance_fearless_game(state, swap_sides=True)
        self.assertEqual(game2.game_number, 2)
        self.assertEqual(game2.blue_team, "Apex Tempo")
        self.assertEqual(game2.red_team, "Cloud9 Benchmark")
        self.assertEqual(len(game2.fearless_locked), 10)

        # Attempting to ban or pick any Game 1 picked champion in Game 2 MUST raise ValueError
        with self.assertRaises(ValueError):
            self.engine.apply_action(game2, state.blue_picks[0])

        pool = self.engine.role_pool_status(game2.fearless_locked)
        self.assertEqual(set(pool.keys()), {"TOP", "JGL", "MID", "BOT", "SUP"})
        for role_stat in pool.values():
            self.assertEqual(role_stat["remaining"], role_stat["total"] - role_stat["locked"])

    def test_03_win_prob_synergy_counter_and_damage_warnings(self) -> None:
        ev = self.engine.evaluate_draft(
            blue_picks=["Rumble", "Vi", "Ahri", "Kaisa", "Rell"],
            red_picks=["Renekton", "LeeSin", "Orianna", "Ezreal", "Alistar"],
        )
        self.assertGreater(ev.blue_win_prob, 0.55)
        self.assertAlmostEqual(ev.blue_win_prob + ev.red_win_prob, 1.0, places=4)
        self.assertTrue(any("Vi+Ahri" in s for s in ev.blue_synergies))
        self.assertTrue(any("Kaisa+Rell" in s for s in ev.blue_synergies))
        self.assertEqual(ev.blue_comp_warnings, ())

        # All-AD no-engage comp triggers both damage and engage warnings
        bad_comp = self.engine.evaluate_draft(
            blue_picks=["Renekton", "Viego", "Corki", "Jinx", "Poppy"],
            red_picks=["Ornn", "Sejuani", "Azir", "Xayah", "Rakan"],
        )
        self.assertTrue(any("Low magic damage" in w for w in bad_comp.blue_comp_warnings))
        self.assertLess(bad_comp.blue_win_prob, 0.5)

    def test_04_grid_graphql_and_custom_payload_parsing(self) -> None:
        gql_payload = {
            "data": {
                "seriesState": {
                    "id": "live-999",
                    "games": [
                        {
                            "id": "g1",
                            "durationSec": 1800,
                            "finished": True,
                            "winner": "TeamAlpha",
                            "teams": [
                                {
                                    "name": "TeamAlpha",
                                    "side": "BLUE",
                                    "totalGold": 60000,
                                    "goldAt15m": 27000,
                                    "bans": [{"championId": "Azir"}],
                                    "objectives": {"dragons": {"count": 3}, "barons": {"count": 1}, "towers": {"count": 8}, "voidgrubs": {"count": 5}},
                                    "players": [{"nickname": "P1", "role": "MID", "championId": "Ahri", "gold": 13000, "kills": 5, "deaths": 1, "assists": 7}],
                                },
                                {
                                    "name": "TeamBeta",
                                    "side": "RED",
                                    "totalGold": 52000,
                                    "goldAt15m": 25000,
                                    "bans": [{"championId": "Rumble"}],
                                    "objectives": {"dragons": {"count": 1}, "barons": {"count": 0}, "towers": {"count": 3}, "voidgrubs": {"count": 1}},
                                    "players": [{"nickname": "P2", "role": "MID", "championId": "Orianna", "gold": 11000, "kills": 1, "deaths": 5, "assists": 2}],
                                },
                            ],
                        }
                    ],
                }
            }
        }
        parsed = parse_grid_series_payload(gql_payload)
        reports = GridScoutingAnalyzer.summarize_teams(parsed)
        self.assertEqual(len(reports), 2)
        alpha = next(r for r in reports if r.team_name == "TeamAlpha")
        self.assertEqual(alpha.win_rate_pct, 100.0)
        self.assertEqual(alpha.avg_gold_diff_15m, 2000.0)
        self.assertEqual(alpha.macro_archetype, "Early Voidgrub / Snowball Tempo")

        with self.assertRaises(ValueError):
            parse_grid_series_payload({"invalid": True})

    def test_05_cli_commands_exit_zero(self) -> None:
        self.assertEqual(cli_main(["scout"]), 0)
        self.assertEqual(cli_main(["evaluate", "--blue", "Rumble,Vi,Ahri,Kaisa,Rell", "--red", "Ornn,Sejuani,Azir,Xayah,Rakan"]), 0)
        self.assertEqual(cli_main(["recommend", "--locked", "Rumble,Vi,Ahri", "--steps", "Skarner,Aurora"]), 0)


if __name__ == "__main__":
    unittest.main()
