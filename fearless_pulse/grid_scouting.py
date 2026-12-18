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
    avg_gold_diff_15m: Optional[float]  # None when dataset lacks explicit 15m gold snapshots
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


def _round_half_up(x: float, ndigits: int) -> float:
    factor = 10 ** ndigits
    val = math.floor(x * factor + 0.5) / factor
    return 0.0 if val == 0.0 else val


def _safe_opt_int(val: Any) -> Optional[int]:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, int):
        return val
    if isinstance(val, float):
        if not math.isfinite(val):
            return None
        return int(val)
    if isinstance(val, str):
        s = val.strip()
        if not s:
            return None
        try:
            f = float(s)
        except ValueError:
            return None
        if not math.isfinite(f):
            return None
        return int(f)
    return None


def _safe_int(val: Any, default: int = 0) -> int:
    parsed = _safe_opt_int(val)
    return default if parsed is None else parsed


def _extract_series_list(payload: Any) -> List[Dict[str, Any]]:
    """Accepts GRID GraphQL `{data:{seriesState|series:...}}`, `{series:[...]}`, single `{games:[...]}`, or list."""
    if isinstance(payload, list):
        return [s for s in payload if isinstance(s, dict) and isinstance(s.get("games"), list)]
    if not isinstance(payload, dict):
        raise ValueError("GRID payload must be a JSON object or array of series.")
    if isinstance(payload.get("data"), dict):
        inner = payload["data"]
        if isinstance(inner.get("series"), list):
            return [s for s in inner["series"] if isinstance(s, dict)]
        if isinstance(inner.get("series"), dict):
            return [inner["series"]]
        if isinstance(inner.get("seriesState"), dict):
            return [inner["seriesState"]]
    if isinstance(payload.get("series"), list):
        return [s for s in payload["series"] if isinstance(s, dict)]
    if isinstance(payload.get("series"), dict):
        return [payload["series"]]
    if isinstance(payload.get("games"), list):
        return [payload]
    raise ValueError("Unrecognized GRID Series State structure: missing `games` or `series`.")


def _parse_objectives(raw_obj: Any) -> Tuple[int, int, int, int, Optional[bool], Optional[bool]]:
    """Parse either official GRID `objectives: [{type, completionCount, completedFirst}]` array or dict."""
    dragons = 0
    barons = 0
    towers = 0
    voidgrubs = 0
    first_dragon: Optional[bool] = None
    first_baron: Optional[bool] = None

    if isinstance(raw_obj, list):
        for item in raw_obj:
            if not isinstance(item, dict):
                continue
            otype = str(item.get("type") or item.get("id") or "").lower()
            cnt = _safe_int(item.get("completionCount", item.get("count", 0)), 0)
            cf = item.get("completedFirst")
            if "dragon" in otype or "drake" in otype:
                dragons += cnt
                if isinstance(cf, bool) and cf:
                    first_dragon = True
            elif "baron" in otype or "nashor" in otype:
                barons += cnt
                if isinstance(cf, bool) and cf:
                    first_baron = True
            elif "tower" in otype or "turret" in otype:
                towers += cnt
            elif "grub" in otype or "horde" in otype:
                voidgrubs += cnt
        return dragons, barons, towers, voidgrubs, first_dragon, first_baron

    if isinstance(raw_obj, dict):
        def _dict_cnt(key: str) -> int:
            node = raw_obj.get(key)
            if isinstance(node, dict):
                return _safe_int(node.get("completionCount", node.get("count", 0)), 0)
            return _safe_int(node, 0)

        dragons = _dict_cnt("dragons")
        barons = _dict_cnt("barons")
        towers = _dict_cnt("towers")
        voidgrubs = _dict_cnt("voidgrubs")

    return dragons, barons, towers, voidgrubs, first_dragon, first_baron


def _extract_bans_from_draft_actions(draft_actions: Any, team_id: str, team_name: str) -> List[str]:
    if not isinstance(draft_actions, list):
        return []
    out: List[str] = []
    for act in draft_actions:
        if not isinstance(act, dict):
            continue
        atype = str(act.get("type") or act.get("actionType") or "").lower()
        if atype != "ban":
            continue
        drafter = act.get("drafter")
        d_id = str(drafter.get("id") or "") if isinstance(drafter, dict) else ""
        d_name = str(drafter.get("name") or "") if isinstance(drafter, dict) else ""
        if (team_id and d_id == team_id) or (team_name and d_name == team_name):
            draftable = act.get("draftable")
            cname = draftable.get("name") if isinstance(draftable, dict) else None
            if not cname and isinstance(act.get("character"), dict):
                cname = act["character"].get("name")
            if cname:
                out.append(str(cname))
    return out


def parse_grid_series_payload(payload: Any) -> List[Dict[str, Any]]:
    """Validate and normalize GRID Series State payloads into canonical series dictionaries."""
    raw_series = _extract_series_list(payload)
    if not raw_series:
        raise ValueError("No valid GRID series found in payload.")

    normalized: List[Dict[str, Any]] = []
    for idx, s in enumerate(raw_series):
        if not isinstance(s, dict):
            continue
        games = s.get("games")
        if not isinstance(games, list) or not games:
            continue
        norm_games: List[Dict[str, Any]] = []
        for g_idx, g in enumerate(games):
            if not isinstance(g, dict):
                continue
            raw_teams = g.get("teams")
            if not isinstance(raw_teams, list) or len(raw_teams) != 2:
                continue
            if not all(isinstance(t, dict) for t in raw_teams):
                continue

            draft_actions = g.get("draftActions")
            parsed_teams: List[Dict[str, Any]] = []
            raw_first_drag: List[Optional[bool]] = []
            raw_first_baron: List[Optional[bool]] = []
            raw_won: List[Optional[bool]] = []

            for t_idx, t in enumerate(raw_teams):
                dragons, barons, towers, voidgrubs, obj_fd, obj_fb = _parse_objectives(t.get("objectives"))
                team_id = str(t.get("id") or "")
                team_name = str(t.get("name") or f"Team {t_idx + 1}")

                bans_raw = t.get("bans")
                bans: List[str] = []
                if isinstance(bans_raw, list):
                    for b in bans_raw:
                        if b is None:
                            continue
                        if isinstance(b, dict):
                            b_name = b.get("championId") or b.get("name")
                            if b_name:
                                bans.append(str(b_name))
                        else:
                            bans.append(str(b))
                if not bans:
                    bans = _extract_bans_from_draft_actions(draft_actions, team_id, team_name)

                players_raw = t.get("players")
                players: List[Dict[str, Any]] = []
                if isinstance(players_raw, list):
                    for p in players_raw:
                        if not isinstance(p, dict):
                            continue
                        char_obj = p.get("character")
                        char_name = char_obj.get("name") if isinstance(char_obj, dict) else None
                        players.append(
                            {
                                "nickname": str(p.get("nickname") or p.get("name") or "Player"),
                                "role": str(p.get("role") or "FLEX").upper(),
                                "championId": str(p.get("championId") or char_name or "Unknown"),
                                "gold": _safe_int(
                                    p.get("gold") if p.get("gold") is not None else (
                                        p.get("netWorth") if p.get("netWorth") is not None else p.get("money")
                                    ),
                                    0,
                                ),
                                "kills": _safe_int(p.get("kills"), 0),
                                "deaths": _safe_int(p.get("deaths"), 0),
                                "assists": _safe_int(
                                    p.get("assists") if p.get("assists") is not None else p.get("killAssistsGiven"),
                                    0,
                                ),
                            }
                        )

                raw_total_gold = (
                    t.get("totalGold")
                    if t.get("totalGold") is not None
                    else (t.get("netWorth") if t.get("netWorth") is not None else t.get("money"))
                )
                total_gold = _safe_int(raw_total_gold, sum(p["gold"] for p in players))
                gold_15m = _safe_opt_int(t.get("goldAt15m"))

                explicit_fd = t.get("firstDragon") if isinstance(t.get("firstDragon"), bool) else obj_fd
                explicit_fb = t.get("firstBaron") if isinstance(t.get("firstBaron"), bool) else obj_fb
                raw_first_drag.append(explicit_fd)
                raw_first_baron.append(explicit_fb)
                raw_won.append(t.get("won") if isinstance(t.get("won"), bool) else None)

                parsed_teams.append(
                    {
                        "name": team_name,
                        "side": str(t.get("side") or ("BLUE" if t_idx == 0 else "RED")).upper(),
                        "totalGold": total_gold,
                        "goldAt15m": gold_15m,
                        "firstDragon": False,
                        "firstBaron": False,
                        "bans": bans,
                        "dragons": dragons,
                        "barons": barons,
                        "towers": towers,
                        "voidgrubs": voidgrubs,
                        "players": players,
                    }
                )

            # Resolve firstDragon / firstBaron without double-counting (max 1 team per game)
            if raw_first_drag[0] is not None or raw_first_drag[1] is not None:
                parsed_teams[0]["firstDragon"] = bool(raw_first_drag[0])
                parsed_teams[1]["firstDragon"] = bool(raw_first_drag[1]) and not parsed_teams[0]["firstDragon"]
            elif parsed_teams[0]["dragons"] > 0 and parsed_teams[1]["dragons"] == 0:
                parsed_teams[0]["firstDragon"] = True
            elif parsed_teams[1]["dragons"] > 0 and parsed_teams[0]["dragons"] == 0:
                parsed_teams[1]["firstDragon"] = True

            if raw_first_baron[0] is not None or raw_first_baron[1] is not None:
                parsed_teams[0]["firstBaron"] = bool(raw_first_baron[0])
                parsed_teams[1]["firstBaron"] = bool(raw_first_baron[1]) and not parsed_teams[0]["firstBaron"]
            elif parsed_teams[0]["barons"] > 0 and parsed_teams[1]["barons"] == 0:
                parsed_teams[0]["firstBaron"] = True
            elif parsed_teams[1]["barons"] > 0 and parsed_teams[0]["barons"] == 0:
                parsed_teams[1]["firstBaron"] = True

            winner = str(g.get("winner") or "").strip()
            if not winner:
                if raw_won[0] is True and raw_won[1] is not True:
                    winner = parsed_teams[0]["name"]
                elif raw_won[1] is True and raw_won[0] is not True:
                    winner = parsed_teams[1]["name"]
                else:
                    winner = (
                        parsed_teams[0]["name"]
                        if parsed_teams[0]["totalGold"] >= parsed_teams[1]["totalGold"]
                        else parsed_teams[1]["name"]
                    )

            clock_obj = g.get("clock")
            clock_sec = clock_obj.get("currentSeconds") if isinstance(clock_obj, dict) else None
            duration_sec = _safe_int(
                g.get("durationSec") if g.get("durationSec") is not None else clock_sec,
                1900,
            )

            norm_games.append(
                {
                    "id": str(g.get("id") or f"g{g_idx + 1}"),
                    "durationSec": duration_sec,
                    "finished": bool(g.get("finished")) if isinstance(g.get("finished"), bool) else True,
                    "winner": winner,
                    "teams": parsed_teams,
                }
            )
        if norm_games:
            normalized.append(
                {
                    "id": str(s.get("id") or f"series-{idx + 1}"),
                    "tournament": str(s.get("tournament") or "Imported GRID Series"),
                    "format": str(s.get("format") or "Bo3"),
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
    return _round_half_up(entropy, 2)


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
                            "gd15_games": 0,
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
                    if team["goldAt15m"] is not None and opp["goldAt15m"] is not None:
                        b["gd15_sum"] += team["goldAt15m"] - opp["goldAt15m"]
                        b["gd15_games"] += 1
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
            avg_gd15 = _round_half_up(b["gd15_sum"] / b["gd15_games"], 1) if b["gd15_games"] else None
            avg_grubs = _round_half_up(b["voidgrubs"] / g, 2)
            avg_drags = _round_half_up(b["dragons"] / g, 2)
            win_rate_pct = _round_half_up((b["wins"] / g) * 100.0, 1)
            early_wr = _round_half_up((b["early_wins"] / b["early_games"]) * 100.0, 1) if b["early_games"] else 0.0
            late_wr = _round_half_up((b["late_wins"] / b["late_games"]) * 100.0, 1) if b["late_games"] else 0.0

            if avg_grubs >= 3.5 and (avg_gd15 is None or avg_gd15 > 500):
                archetype = "Early Voidgrub / Snowball Tempo"
            elif avg_drags >= 2.5 and late_wr >= early_wr:
                archetype = "Dragon-Soul Late Scaling"
            elif (avg_gd15 is not None and avg_gd15 > 0) or (avg_gd15 is None and win_rate_pct >= 50.0):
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
                    win_rate_pct=win_rate_pct,
                    avg_gold_diff_15m=avg_gd15,
                    first_dragon_rate_pct=_round_half_up((b["first_drag"] / g) * 100.0, 1),
                    first_baron_rate_pct=_round_half_up((b["first_baron"] / g) * 100.0, 1),
                    avg_dragons=avg_drags,
                    avg_voidgrubs=avg_grubs,
                    avg_towers=_round_half_up(b["towers"] / g, 2),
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
