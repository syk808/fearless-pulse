"""Deterministic unit, Bo5 Fearless, flex-matching, GRID schema & CLI tests for FearlessPulse."""

from __future__ import annotations

import unittest

from fearless_pulse.cli import main as cli_main
from fearless_pulse.draft_engine import PRO_DRAFT_SEQUENCE, DraftEngine, DraftState
from fearless_pulse.grid_scouting import GridScoutingAnalyzer, parse_grid_series_payload


class FearlessPulsePythonTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = DraftEngine()

    def test_01_catalog_75_champs_and_sample_grid_integrity(self) -> None:
        self.assertEqual(len(self.engine.champions), 75)
        self.assertEqual(len(self.engine.synergies), 30)
        self.assertEqual(len(self.engine.counters), 30)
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
                self.assertEqual(len(picks), 10)
                self.assertEqual(bans & picks, set())
                self.assertEqual(series_picks & picks, set())
                series_picks |= picks

    def test_02_full_5_game_bo5_fearless_100_steps_no_exhaustion(self) -> None:
        state = DraftState(series_format="Bo5", blue_team="Cloud9 Benchmark", red_team="Apex Tempo")
        all_picked: set[str] = set()

        for game_num in range(1, 6):
            self.assertEqual(state.game_number, game_num)
            self.assertEqual(len(state.fearless_locked), (game_num - 1) * 10)
            for _ in range(len(PRO_DRAFT_SEQUENCE)):
                recs = self.engine.recommend_next(state, top_k=1)
                self.assertEqual(len(recs), 1, f"Stalled at Game {game_num} step {state.step_index}")
                state = self.engine.apply_action(state, recs[0].champion_id)

            self.assertTrue(state.is_complete)
            self.assertEqual(len(state.blue_picks), 5)
            self.assertEqual(len(state.red_picks), 5)
            game_picks = set(state.blue_picks) | set(state.red_picks)
            self.assertEqual(len(game_picks), 10)
            self.assertEqual(all_picked & game_picks, set())
            all_picked |= game_picks

            if game_num < 5:
                next_game = DraftEngine.advance_fearless_game(state, swap_sides=True)
                self.assertEqual(next_game.blue_team, state.red_team)
                self.assertEqual(next_game.red_team, state.blue_team)
                with self.assertRaises(ValueError):
                    self.engine.apply_action(next_game, state.blue_picks[0])
                state = next_game

        self.assertEqual(len(all_picked), 50)
        with self.assertRaises(ValueError):
            DraftEngine.advance_fearless_game(state, swap_sides=True)

    def test_03_bipartite_flex_reassignment_recommends_pure_top_after_rumble_b1(self) -> None:
        # Step 0..5: 6 bans, Step 6: Blue B1 = Rumble (TOP/MID), Step 7..8: Red R1/R2, Step 9: Blue B2
        state = DraftState()
        for cid in ["Azir", "Orianna", "Ahri", "Syndra", "Sylas", "Taliyah"]:
            state = self.engine.apply_action(state, cid)
        state = self.engine.apply_action(state, "Rumble")  # Blue B1 flex TOP/MID
        state = self.engine.apply_action(state, "Vi")  # Red R1
        state = self.engine.apply_action(state, "Kaisa")  # Red R2
        # Now Blue B2 PICK: Rumble can flex MID, so pure TOP champions (KSante/Ornn/Ambessa) MUST be eligible!
        recs = self.engine.recommend_next(state, top_k=75)
        rec_ids = {r.champion_id for r in recs}
        self.assertIn("KSante", rec_ids)
        self.assertIn("Ornn", rec_ids)
        self.assertIn("Ambessa", rec_ids)

    def test_04_win_prob_synergy_counter_duplicates_and_warnings(self) -> None:
        ev = self.engine.evaluate_draft(
            blue_picks=["Rumble", "Vi", "Ahri", "Kaisa", "Rell"],
            red_picks=["Renekton", "LeeSin", "Orianna", "Ezreal", "Alistar"],
        )
        self.assertGreater(ev.blue_win_prob, 0.55)
        self.assertEqual(round(ev.blue_win_prob + ev.red_win_prob, 4), 1.0)
        self.assertTrue(any("Vi+Ahri" in s for s in ev.blue_synergies))
        self.assertTrue(any("Kaisa+Rell" in s for s in ev.blue_synergies))
        self.assertEqual(ev.blue_comp_warnings, ())

        # Duplicate picks within or across teams must raise ValueError
        with self.assertRaises(ValueError):
            self.engine.evaluate_draft(["Vi", "Vi"], ["Ornn"])
        with self.assertRaises(ValueError):
            self.engine.evaluate_draft(["Vi"], ["Vi"])

        # 2-pick duplicate single-role warning triggers immediately
        dup_role = self.engine.evaluate_draft(["KSante", "Renekton"], ["Ornn", "Sejuani"])
        self.assertTrue(any("Duplicate role" in w for w in dup_role.blue_comp_warnings))

        # All-AD comp triggers damage warning
        bad_comp = self.engine.evaluate_draft(
            blue_picks=["Renekton", "Viego", "Corki", "Jinx", "Poppy"],
            red_picks=["Ornn", "Sejuani", "Azir", "Xayah", "Rakan"],
        )
        self.assertTrue(any("Low magic damage" in w for w in bad_comp.blue_comp_warnings))
        self.assertLess(bad_comp.blue_win_prob, 0.5)

    def test_05_official_grid_graphql_array_schema_null_safety_and_first_obj(self) -> None:
        # Official GRID Series State shape with array objectives, draftActions, won, netWorth, null character
        official_gql = {
            "data": {
                "seriesState": {
                    "id": "grid-live-2629390",
                    "format": "Bo3",
                    "games": [
                        None,
                        {
                            "id": "g1",
                            "finished": True,
                            "clock": {"currentSeconds": 1820},
                            "draftActions": [
                                {"type": "ban", "drafter": {"id": "t1"}, "draftable": {"name": "Azir"}},
                                {"type": "ban", "drafter": {"id": "t2"}, "draftable": {"name": "Rumble"}},
                                {"type": "pick", "drafter": {"id": "t1"}, "draftable": {"name": "Ahri"}},
                            ],
                            "teams": [
                                {
                                    "id": "t1",
                                    "name": "Cloud9 Live",
                                    "side": "BLUE",
                                    "won": True,
                                    "netWorth": 63500,
                                    "objectives": [
                                        {"type": "slayDragon", "completionCount": 3, "completedFirst": True},
                                        {"type": "slayBaron", "completionCount": 1, "completedFirst": True},
                                        {"type": "destroyTower", "completionCount": 9},
                                        {"type": "slayVoidgrub", "completionCount": 5},
                                    ],
                                    "players": [
                                        {
                                            "name": "Mid1",
                                            "kills": 6,
                                            "deaths": 1,
                                            "killAssistsGiven": 8,
                                            "netWorth": 14000,
                                            "character": {"name": "Ahri"},
                                        },
                                        {"name": "NullChar", "character": None, "kills": "bad"},
                                    ],
                                },
                                {
                                    "id": "t2",
                                    "name": "Rival Live",
                                    "side": "RED",
                                    "won": False,
                                    "netWorth": 54000,
                                    "objectives": [
                                        {"type": "slayDragon", "completionCount": 2, "completedFirst": False},
                                        {"type": "slayBaron", "completionCount": 0},
                                        {"type": "destroyTower", "completionCount": 3},
                                        {"type": "slayVoidgrub", "completionCount": 1},
                                    ],
                                    "players": [
                                        {
                                            "name": "Mid2",
                                            "kills": 1,
                                            "deaths": 6,
                                            "killAssistsGiven": 2,
                                            "netWorth": 11000,
                                            "character": {"name": "Orianna"},
                                        }
                                    ],
                                },
                            ],
                        },
                    ],
                }
            }
        }
        parsed = parse_grid_series_payload(official_gql)
        reports = GridScoutingAnalyzer.summarize_teams(parsed)
        c9 = next(r for r in reports if r.team_name == "Cloud9 Live")
        rival = next(r for r in reports if r.team_name == "Rival Live")
        self.assertEqual(c9.wins, 1)
        self.assertEqual(rival.wins, 0)
        self.assertIsNone(c9.avg_gold_diff_15m)  # Honest None when 15m snapshot absent
        self.assertEqual(c9.first_dragon_rate_pct, 100.0)
        self.assertEqual(rival.first_dragon_rate_pct, 0.0)
        self.assertEqual(c9.avg_voidgrubs, 5.0)
        self.assertEqual(c9.most_banned_against, (("Rumble", 1),))
        self.assertEqual(rival.most_banned_against, (("Azir", 1),))

        # Omitted firstDragon when BOTH teams take dragons must NOT double-count 100% + 100%
        both_drags = {
            "games": [
                {
                    "winner": "A",
                    "teams": [
                        {"name": "A", "objectives": {"dragons": {"count": 3}}},
                        {"name": "B", "objectives": {"dragons": {"count": 2}}},
                    ],
                }
            ]
        }
        r_both = GridScoutingAnalyzer.summarize_teams(parse_grid_series_payload(both_drags))
        self.assertEqual(sum(r.first_dragon_rate_pct for r in r_both), 0.0)

        # Malformed payloads raise clean ValueError (never AttributeError)
        for bad in [{"invalid": True}, {"series": [None]}, {"games": [{"teams": [None, None]}]}]:
            with self.assertRaises(ValueError):
                parse_grid_series_payload(bad)

    def test_06_ban_ev_formatting_never_has_plus_minus(self) -> None:
        state = DraftState()
        for cid in [
            "Ornn", "KSante", "Gnar", "Renekton", "Jax", "Gragas",
            "Skarner", "Nidalee", "Ezreal", "Vi", "Kaisa", "Lulu", "Rell",
        ]:
            state = self.engine.apply_action(state, cid)
        recs = self.engine.recommend_next(state, top_k=75)
        for r in recs:
            self.assertNotIn("+-", r.rationale)

    def test_07_cli_commands_exit_zero(self) -> None:
        self.assertEqual(cli_main(["scout"]), 0)
        self.assertEqual(
            cli_main(["evaluate", "--blue", "Rumble,Vi,Ahri,Kaisa,Rell", "--red", "Ornn,Sejuani,Azir,Xayah,Rakan"]),
            0,
        )
        self.assertEqual(cli_main(["recommend", "--locked", "Rumble,Vi,Ahri", "--steps", "Skarner,Aurora"]), 0)


if __name__ == "__main__":
    unittest.main()
