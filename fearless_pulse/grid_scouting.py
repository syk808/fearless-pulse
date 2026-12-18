"""Official GRID Series State JSON/GraphQL schema parser & automated LoL macro scouting engine."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


@dataclass(frozen=True)
class TeamMacroReport:
    team_name: str
    games_played: int
    wins: int
    win_rate_pct: float
    avg_gold_diff_15m: float
    first_dragon_rate_pct: float
    first_baron_rate_pct: float
    avg_dragons: float
    avg_voidgrubs: float
    avg_towers: float
    early_game_win_rate_pct: float  # Games < 32 min (1920s)
    late_game_win_rate_pct: float  # Games >= 32 min (1920s)
    champion_pool_entropy: float  # Shannon entropy (bits) across unique picks
    macro_archetype: str
    top_priority_picks: Tuple[Tuple[str, int], ...]
    most_banned_against: Tuple[Tuple[str, int], ...]


def _extract_series_list(payload: Any) -> List[Dict[str, Any]]:
    """Accepts either GRID GraphQL `{data:{series:...}}`, `{series:[...]}`, single `{games:[...]}`, or list."""
    if isinstance(payload, list):
        return [s for s in payload if isinstance(s, dict) and isinstance(s.get("games"), list)]
    if not isinstance(payload, dict):
        raise ValueError("GRID payload must be a JSON object or array of series.")
    if "data" in payload and isinstance(payload["data"], dict):
        inner = payload["data"]
        if isinstance(inner.get("series"), list):
            return inner["series"]
        if isinstance(inner.get("series"), dict):
            return [inner["series"]]
        if isinstance(inner.get("seriesState"), dict):
            return [inner["seriesState"]]
    if isinstance(payload.get("series"), list):
        return payload["series"]
    if isinstance(payload.get("series"), dict):
        return [payload["series"]]
    if isinstance(payload.get("games"), list):
        return [payload]
    raise ValueError("Unrecognized GRID Series State structure: missing `games` or `series`.")


def parse_grid_series_payload(payload: Any) -> List[Dict[str, Any]]:
    """Validate and normalize GRID Series State payloads into canonical series dictionaries."""
    raw_series = _extract_series_list(payload)
    if not raw_series:
        raise ValueError("No valid GRID series found in payload.")

    normalized: List[Dict[str, Any]] = []
    for idx, s in enumerate(raw_series):
        games = s.get("games", [])
        if not isinstance(games, list) or not games:
            continue
        norm_games: List[Dict[str, Any]] = []
        for g_idx, g in enumerate(games):
            teams = g.get("teams", [])
            if not isinstance(teams, list) or len(teams) != 2:
                continue
            norm_teams = []
            for t in teams:
                obj = t.get("objectives", {}) or {}
                dragons_obj = obj.get("dragons", {})
                dragon_count = (
                    int(dragons_obj.get("count", 0))
                    if isinstance(dragons_obj, dict)
                    else int(dragons_obj or 0)
                )
                barons_obj = obj.get("barons", {})
                baron_count = (
                    int(barons_obj.get("count", 0))
                    if isinstance(barons_obj, dict)
                    else int(barons_obj or 0)
                )
                towers_obj = obj.get("towers", {})
                tower_count = (
                    int(towers_obj.get("count", 0))
                    if isinstance(towers_obj, dict)
                    else int(towers_obj or 0)
                )
                grubs_obj = obj.get("voidgrubs", {})
                grub_count = (
                    int(grubs_obj.get("count", 0))
                    if isinstance(grubs_obj, dict)
                    else int(grubs_obj or 0)
                )
                bans_raw = t.get("bans", []) or []
                bans = [
                    str(b.get("championId") or b.get("name") or b)
                    if isinstance(b, dict)
                    else str(b)
                    for b in bans_raw
                ]
                players_raw = t.get("players", []) or []
                players = [
                    {
                        "nickname": str(p.get("nickname") or p.get("name") or "Player"),
                        "role": str(p.get("role") or "FLEX").upper(),
                        "championId": str(p.get("championId") or p.get("character", {}).get("name") or "Unknown"),
                        "gold": int(p.get("gold", 0) or 0),
                        "kills": int(p.get("kills", 0) or 0),
                        "deaths": int(p.get("deaths", 0) or 0),
                        "assists": int(p.get("assists", 0) or 0),
                    }
                    for p in players_raw
                ]
                norm_teams.append(
                    {
                        "name": str(t.get("name", "Team")),
                        "side": str(t.get("side", "BLUE")).upper(),
                        "totalGold": int(t.get("totalGold", 0) or 0),
                        "goldAt15m": int(t.get("goldAt15m", t.get("totalGold", 0)) or 0),
                        "firstDragon": bool(t.get("firstDragon", dragon_count > 0)),
                        "firstBaron": bool(t.get("firstBaron", baron_count > 0)),
                        "bans": bans,
                        "dragons": dragon_count,
                        "barons": baron_count,
                        "towers": tower_count,
                        "voidgrubs": grub_count,
                        "players": players,
                    }
                )
            winner = g.get("winner")
            if not winner:
                winner = norm_teams[0]["name"] if norm_teams[0]["totalGold"] >= norm_teams[1]["totalGold"] else norm_teams[1]["name"]
            norm_games.append(
                {
                    "id": str(g.get("id", f"g{g_idx + 1}")),
                    "durationSec": int(g.get("durationSec", 1900) or 1900),
                    "finished": bool(g.get("finished", True)),
                    "winner": str(winner),
                    "teams": norm_teams,
                }
            )
        if norm_games:
            normalized.append(
                {
                    "id": str(s.get("id", f"series-{idx + 1}")),
                    "tournament": str(s.get("tournament", "Imported GRID Series")),
                    "format": str(s.get("format", "Bo3")),
                    "games": norm_games,
                }
            )
    if not normalized:
        raise ValueError("GRID payload contained no games with 2 valid teams.")
    return normalized


def _shannon_entropy(counts: Dict[str, int]) -> float:
    total = sum(counts.values())
    if total == 0:
        return 0.0
    entropy = 0.0
    for cnt in counts.values():
        if cnt > 0:
            p = cnt / total
            entropy -= p * math.log2(p)
    return round(entropy, 2)


class GridScoutingAnalyzer:
    """Computes automated macro scouting profiles from normalized GRID Series State games."""

    @staticmethod
    def load_sample_series(data_path: Optional[Path] = None) -> List[Dict[str, Any]]:
        if data_path is None:
            data_path = Path(__file__).resolve().parent.parent / "data" / "sample_grid_series.json"
        raw = json.loads(data_path.read_text(encoding="utf-8"))
        return parse_grid_series_payload(raw)

    @staticmethod
    def summarize_teams(series_list: List[Dict[str, Any]]) -> List[TeamMacroReport]:
        buckets: Dict[str, Dict[str, Any]] = {}

        for series in series_list:
            for game in series["games"]:
                t0, t1 = game["teams"][0], game["teams"][1]
                dur = game["durationSec"]
                is_early = dur < 1920
                for team, opp in ((t0, t1), (t1, t0)):
                    name = team["name"]
                    if name not in buckets:
                        buckets[name] = {
                            "games": 0,
                            "wins": 0,
                            "gd15_sum": 0.0,
                            "first_drag": 0,
                            "first_baron": 0,
                            "dragons": 0,
                            "voidgrubs": 0,
                            "towers": 0,
                            "early_games": 0,
                            "early_wins": 0,
                            "late_games": 0,
                            "late_wins": 0,
                            "picks": {},
                            "banned_against": {},
                        }
                    b = buckets[name]
                    won = game["winner"] == name
                    b["games"] += 1
                    b["wins"] += int(won)
                    b["gd15_sum"] += team["goldAt15m"] - opp["goldAt15m"]
                    b["first_drag"] += int(team["firstDragon"])
                    b["first_baron"] += int(team["firstBaron"])
                    b["dragons"] += team["dragons"]
                    b["voidgrubs"] += team["voidgrubs"]
                    b["towers"] += team["towers"]
                    if is_early:
                        b["early_games"] += 1
                        b["early_wins"] += int(won)
                    else:
                        b["late_games"] += 1
                        b["late_wins"] += int(won)
                    for p in team["players"]:
                        cid = p["championId"]
                        b["picks"][cid] = b["picks"].get(cid, 0) + 1
                    for ban_id in opp["bans"]:
                        b["banned_against"][ban_id] = b["banned_against"].get(ban_id, 0) + 1

        reports: List[TeamMacroReport] = []
        for name, b in buckets.items():
            g = b["games"]
            avg_gd15 = round(b["gd15_sum"] / g, 1)
            avg_grubs = round(b["voidgrubs"] / g, 2)
            avg_drags = round(b["dragons"] / g, 2)
            early_wr = round((b["early_wins"] / b["early_games"]) * 100.0, 1) if b["early_games"] else 0.0
            late_wr = round((b["late_wins"] / b["late_games"]) * 100.0, 1) if b["late_games"] else 0.0

            if avg_grubs >= 3.5 and avg_gd15 > 500:
                archetype = "Early Voidgrub / Snowball Tempo"
            elif avg_drags >= 2.5 and late_wr >= early_wr:
                archetype = "Dragon-Soul Late Scaling"
            elif avg_gd15 > 0:
                archetype = "Balanced Skirmish Control"
            else:
                archetype = "Reactive Mid-Game Counterpunch"

            top_picks = tuple(sorted(b["picks"].items(), key=lambda kv: (-kv[1], kv[0]))[:5])
            top_bans = tuple(sorted(b["banned_against"].items(), key=lambda kv: (-kv[1], kv[0]))[:5])
            reports.append(
                TeamMacroReport(
                    team_name=name,
                    games_played=g,
                    wins=b["wins"],
                    win_rate_pct=round((b["wins"] / g) * 100.0, 1),
                    avg_gold_diff_15m=avg_gd15,
                    first_dragon_rate_pct=round((b["first_drag"] / g) * 100.0, 1),
                    first_baron_rate_pct=round((b["first_baron"] / g) * 100.0, 1),
                    avg_dragons=avg_drags,
                    avg_voidgrubs=avg_grubs,
                    avg_towers=round(b["towers"] / g, 2),
                    early_game_win_rate_pct=early_wr,
                    late_game_win_rate_pct=late_wr,
                    champion_pool_entropy=_shannon_entropy(b["picks"]),
                    macro_archetype=archetype,
                    top_priority_picks=top_picks,
                    most_banned_against=top_bans,
                )
            )

        reports.sort(key=lambda r: (-r.games_played, -r.win_rate_pct, r.team_name))
        return reports
