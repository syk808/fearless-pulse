"""Deterministic Pro LoL Fearless Draft simulator & log-odds Bayesian win-probability engine.

Mathematical specification is mirrored 1:1 in `src/draftEngine.ts` and verified by
cross-language parity tests.
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Set, Tuple

ROLES: Tuple[str, ...] = ("TOP", "JGL", "MID", "BOT", "SUP")

# Official 20-step Pro Tournament Draft sequence:
# Ban1 (6) -> Pick1 (6) -> Ban2 (4) -> Pick2 (4)
PRO_DRAFT_SEQUENCE: Tuple[Tuple[str, str], ...] = (
    ("BLUE", "BAN"),
    ("RED", "BAN"),
    ("BLUE", "BAN"),
    ("RED", "BAN"),
    ("BLUE", "BAN"),
    ("RED", "BAN"),
    ("BLUE", "PICK"),
    ("RED", "PICK"),
    ("RED", "PICK"),
    ("BLUE", "PICK"),
    ("BLUE", "PICK"),
    ("RED", "PICK"),
    ("RED", "BAN"),
    ("BLUE", "BAN"),
    ("RED", "BAN"),
    ("BLUE", "BAN"),
    ("RED", "PICK"),
    ("BLUE", "PICK"),
    ("BLUE", "PICK"),
    ("RED", "PICK"),
)

BLUE_SIDE_PRIOR_LOGIT = 0.08  # Historical pro blue-side first-pick / map prior (~52.0%)


@dataclass(frozen=True)
class Champion:
    id: str
    name: str
    roles: Tuple[str, ...]
    damage: str  # AD | AP | MIXED
    engage: int
    frontline: int
    scaling: int
    early: int
    poke: int
    base_rating: float


@dataclass(frozen=True)
class SynergyEdge:
    a: str
    b: str
    bonus: float
    tag: str


@dataclass(frozen=True)
class CounterEdge:
    winner: str
    loser: str
    bonus: float
    reason: str


@dataclass(frozen=True)
class DraftSlot:
    step_index: int
    side: str  # BLUE | RED
    action: str  # BAN | PICK
    champion_id: str


@dataclass
class DraftState:
    series_format: str = "Bo5"
    game_number: int = 1
    blue_team: str = "Cloud9 Benchmark"
    red_team: str = "Opponent"
    fearless_locked: List[str] = field(default_factory=list)
    blue_bans: List[str] = field(default_factory=list)
    red_bans: List[str] = field(default_factory=list)
    blue_picks: List[str] = field(default_factory=list)
    red_picks: List[str] = field(default_factory=list)
    step_index: int = 0

    @property
    def is_complete(self) -> bool:
        return self.step_index >= len(PRO_DRAFT_SEQUENCE)

    @property
    def next_turn(self) -> Optional[Tuple[str, str]]:
        if self.is_complete:
            return None
        return PRO_DRAFT_SEQUENCE[self.step_index]

    def unavailable_ids(self) -> Set[str]:
        return set(self.fearless_locked) | set(self.blue_bans) | set(self.red_bans) | set(self.blue_picks) | set(self.red_picks)


@dataclass(frozen=True)
class WinProbBreakdown:
    blue_win_prob: float
    red_win_prob: float
    total_logit: float
    side_prior_logit: float
    base_delta_logit: float
    synergy_delta_logit: float
    counter_delta_logit: float
    comp_balance_delta_logit: float
    blue_synergies: Tuple[str, ...]
    red_synergies: Tuple[str, ...]
    blue_counters: Tuple[str, ...]
    red_counters: Tuple[str, ...]
    blue_flex_picks: Tuple[str, ...]
    red_flex_picks: Tuple[str, ...]
    blue_comp_warnings: Tuple[str, ...]
    red_comp_warnings: Tuple[str, ...]


@dataclass(frozen=True)
class PickRecommendation:
    champion_id: str
    champion_name: str
    roles: Tuple[str, ...]
    action: str  # PICK | BAN
    side: str  # BLUE | RED
    delta_win_prob_pct: float
    projected_side_win_prob_pct: float
    rationale: str
    is_flex: bool


def _sigmoid(x: float) -> float:
    return 1.0 / (1.0 + math.exp(-x))


def _round4(x: float) -> float:
    val = round(x, 4)
    return 0.0 if val == 0.0 else val


class DraftEngine:
    """Loads canonical champion data and evaluates Fearless Draft states deterministically."""

    def __init__(self, data_path: Optional[Path] = None) -> None:
        if data_path is None:
            data_path = Path(__file__).resolve().parent.parent / "data" / "champions.json"
        raw = json.loads(data_path.read_text(encoding="utf-8"))
        self.champions: Dict[str, Champion] = {}
        for row in raw["champions"]:
            champ = Champion(
                id=row["id"],
                name=row["name"],
                roles=tuple(row["roles"]),
                damage=row["damage"],
                engage=int(row["engage"]),
                frontline=int(row["frontline"]),
                scaling=int(row["scaling"]),
                early=int(row["early"]),
                poke=int(row["poke"]),
                base_rating=float(row["baseRating"]),
            )
            self.champions[champ.id] = champ

        self.synergies: Tuple[SynergyEdge, ...] = tuple(
            SynergyEdge(a=s["a"], b=s["b"], bonus=float(s["bonus"]), tag=s["tag"])
            for s in raw["synergies"]
        )
        self.counters: Tuple[CounterEdge, ...] = tuple(
            CounterEdge(winner=c["winner"], loser=c["loser"], bonus=float(c["bonus"]), reason=c["reason"])
            for c in raw["counters"]
        )

    def get_champion(self, champion_id: str) -> Champion:
        if champion_id not in self.champions:
            raise ValueError(f"Unknown champion id: {champion_id}")
        return self.champions[champion_id]

    def apply_action(self, state: DraftState, champion_id: str) -> DraftState:
        """Apply the next official 20-step pick or ban, enforcing Fearless lockouts."""
        if state.is_complete:
            raise ValueError("Draft is already complete (20/20 steps).")
        if champion_id not in self.champions:
            raise ValueError(f"Unknown champion id: {champion_id}")
        if champion_id in state.unavailable_ids():
            raise ValueError(f"Champion {champion_id} is unavailable (banned, picked, or Fearless-locked).")

        side, action = PRO_DRAFT_SEQUENCE[state.step_index]
        next_state = DraftState(
            series_format=state.series_format,
            game_number=state.game_number,
            blue_team=state.blue_team,
            red_team=state.red_team,
            fearless_locked=list(state.fearless_locked),
            blue_bans=list(state.blue_bans),
            red_bans=list(state.red_bans),
            blue_picks=list(state.blue_picks),
            red_picks=list(state.red_picks),
            step_index=state.step_index + 1,
        )
        if action == "BAN":
            if side == "BLUE":
                next_state.blue_bans.append(champion_id)
            else:
                next_state.red_bans.append(champion_id)
        else:
            if side == "BLUE":
                next_state.blue_picks.append(champion_id)
            else:
                next_state.red_picks.append(champion_id)
        return next_state

    def advance_fearless_game(self, completed_state: DraftState, swap_sides: bool = True) -> DraftState:
        """Advance to the next game in a Bo3/Bo5 series, locking all previously picked champions."""
        max_games = 3 if completed_state.series_format == "Bo3" else 5
        if completed_state.game_number >= max_games:
            raise ValueError(f"Series format {completed_state.series_format} already at final game {max_games}.")
        if len(completed_state.blue_picks) < 5 or len(completed_state.red_picks) < 5:
            raise ValueError("Complete all 10 picks before locking a Fearless game.")

        locked = list(completed_state.fearless_locked)
        for cid in completed_state.blue_picks + completed_state.red_picks:
            if cid not in locked:
                locked.append(cid)

        blue_team = completed_state.red_team if swap_sides else completed_state.blue_team
        red_team = completed_state.blue_team if swap_sides else completed_state.red_team
        return DraftState(
            series_format=completed_state.series_format,
            game_number=completed_state.game_number + 1,
            blue_team=blue_team,
            red_team=red_team,
            fearless_locked=locked,
        )

    def role_coverage(self, picks: Sequence[str]) -> Set[str]:
        """Compute a valid greedy/backtracking maximum role assignment for a partial or full comp."""
        champs = [self.get_champion(cid) for cid in picks]
        best_roles: Set[str] = set()

        def backtrack(idx: int, used: Set[str]) -> None:
            nonlocal best_roles
            if len(used) > len(best_roles):
                best_roles = set(used)
            if idx == len(champs) or len(best_roles) == len(champs):
                return
            for r in champs[idx].roles:
                if r not in used:
                    used.add(r)
                    backtrack(idx + 1, used)
                    used.remove(r)
            backtrack(idx + 1, used)

        backtrack(0, set())
        return best_roles

    def missing_roles(self, picks: Sequence[str]) -> Tuple[str, ...]:
        covered = self.role_coverage(picks)
        return tuple(r for r in ROLES if r not in covered)

    def _comp_balance_score(self, picks: Sequence[str]) -> Tuple[float, Tuple[str, ...]]:
        if len(picks) < 3:
            return 0.0, ()
        champs = [self.get_champion(cid) for cid in picks]
        score = 0.0
        warnings: List[str] = []

        # 1. Role feasibility check
        covered = self.role_coverage(picks)
        if len(covered) < len(picks):
            score -= 0.25 * (len(picks) - len(covered))
            warnings.append("Duplicate role overlap reduces lane efficiency")

        # 2. Damage diversity check (applies when 3+ picks are locked)
        ap_weight = sum(1.0 if c.damage == "AP" else (0.5 if c.damage == "MIXED" else 0.0) for c in champs)
        ad_weight = sum(1.0 if c.damage == "AD" else (0.5 if c.damage == "MIXED" else 0.0) for c in champs)
        if len(picks) >= 4:
            if ap_weight < 1.0:
                score -= 0.16
                warnings.append("Low magic damage (easy armor stacking)")
            elif ad_weight < 1.0:
                score -= 0.16
                warnings.append("Low physical DPS (easy MR stacking)")
            else:
                score += 0.05

        # 3. Engage & Frontline floor check
        max_engage = max(c.engage for c in champs)
        max_frontline = max(c.frontline for c in champs)
        if len(picks) >= 4:
            if max_engage < 7:
                score -= 0.12
                warnings.append("Weak primary engage (hard to force Baron/Dragon setups)")
            if max_frontline < 7:
                score -= 0.12
                warnings.append("Fragile frontline (vulnerable to dive & poke)")
            if max_engage >= 8 and max_frontline >= 8:
                score += 0.06

        # 4. Flex concealment bonus during Pick Phase 1 (<= 3 picks)
        if len(picks) <= 3:
            flex_count = sum(1 for c in champs if len(c.roles) >= 2)
            score += 0.03 * flex_count

        return score, tuple(warnings)

    def evaluate_draft(
        self,
        blue_picks: Sequence[str],
        red_picks: Sequence[str],
    ) -> WinProbBreakdown:
        """Evaluate Blue vs Red draft win probability via transparent 5-term log-odds decomposition."""
        blue_champs = [self.get_champion(cid) for cid in blue_picks]
        red_champs = [self.get_champion(cid) for cid in red_picks]
        blue_set = set(blue_picks)
        red_set = set(red_picks)

        # 1. Base role meta ratings
        base_blue = sum(c.base_rating for c in blue_champs)
        base_red = sum(c.base_rating for c in red_champs)
        base_delta = base_blue - base_red

        # 2. Duo synergies
        syn_blue = 0.0
        syn_red = 0.0
        blue_syn_tags: List[str] = []
        red_syn_tags: List[str] = []
        for edge in self.synergies:
            if edge.a in blue_set and edge.b in blue_set:
                syn_blue += edge.bonus
                blue_syn_tags.append(f"{edge.a}+{edge.b} ({edge.tag})")
            if edge.a in red_set and edge.b in red_set:
                syn_red += edge.bonus
                red_syn_tags.append(f"{edge.a}+{edge.b} ({edge.tag})")
        syn_delta = syn_blue - syn_red

        # 3. Direct matchup / teamfight counters
        ctr_blue = 0.0
        ctr_red = 0.0
        blue_ctr_tags: List[str] = []
        red_ctr_tags: List[str] = []
        for edge in self.counters:
            if edge.winner in blue_set and edge.loser in red_set:
                ctr_blue += edge.bonus
                blue_ctr_tags.append(f"{edge.winner}>{edge.loser} ({edge.reason})")
            if edge.winner in red_set and edge.loser in blue_set:
                ctr_red += edge.bonus
                red_ctr_tags.append(f"{edge.winner}>{edge.loser} ({edge.reason})")
        ctr_delta = ctr_blue - ctr_red

        # 4. Composition balance (damage profile, engage, frontline, flex)
        comp_blue, blue_warns = self._comp_balance_score(blue_picks)
        comp_red, red_warns = self._comp_balance_score(red_picks)
        comp_delta = comp_blue - comp_red

        total_logit = BLUE_SIDE_PRIOR_LOGIT + base_delta + syn_delta + ctr_delta + comp_delta
        blue_prob = _sigmoid(total_logit)
        red_prob = 1.0 - blue_prob

        blue_flex = tuple(c.name for c in blue_champs if len(c.roles) >= 2)
        red_flex = tuple(c.name for c in red_champs if len(c.roles) >= 2)

        return WinProbBreakdown(
            blue_win_prob=_round4(blue_prob),
            red_win_prob=_round4(red_prob),
            total_logit=_round4(total_logit),
            side_prior_logit=_round4(BLUE_SIDE_PRIOR_LOGIT),
            base_delta_logit=_round4(base_delta),
            synergy_delta_logit=_round4(syn_delta),
            counter_delta_logit=_round4(ctr_delta),
            comp_balance_delta_logit=_round4(comp_delta),
            blue_synergies=tuple(blue_syn_tags),
            red_synergies=tuple(red_syn_tags),
            blue_counters=tuple(blue_ctr_tags),
            red_counters=tuple(red_ctr_tags),
            blue_flex_picks=blue_flex,
            red_flex_picks=red_flex,
            blue_comp_warnings=blue_warns,
            red_comp_warnings=red_warns,
        )

    def recommend_next(self, state: DraftState, top_k: int = 5) -> List[PickRecommendation]:
        """Rank the top-K highest-EV next picks (or highest-threat opponent bans) under Fearless lockouts."""
        turn = state.next_turn
        if turn is None:
            return []
        side, action = turn
        unavailable = state.unavailable_ids()
        candidates = [c for cid, c in self.champions.items() if cid not in unavailable]

        baseline = self.evaluate_draft(state.blue_picks, state.red_picks)
        base_side_prob = baseline.blue_win_prob if side == "BLUE" else baseline.red_win_prob

        scored: List[PickRecommendation] = []
        if action == "PICK":
            own_picks = state.blue_picks if side == "BLUE" else state.red_picks
            needed_roles = set(self.missing_roles(own_picks))
            for c in candidates:
                # Filter to champions that can fill an open role slot
                if needed_roles and not (set(c.roles) & needed_roles):
                    continue
                new_blue = list(state.blue_picks) + ([c.id] if side == "BLUE" else [])
                new_red = list(state.red_picks) + ([c.id] if side == "RED" else [])
                ev = self.evaluate_draft(new_blue, new_red)
                proj_prob = ev.blue_win_prob if side == "BLUE" else ev.red_win_prob
                delta_pct = round((proj_prob - base_side_prob) * 100.0, 2)

                reasons: List[str] = []
                new_syns = ev.blue_synergies if side == "BLUE" else ev.red_synergies
                old_syns = baseline.blue_synergies if side == "BLUE" else baseline.red_synergies
                added_syns = [s for s in new_syns if s not in old_syns]
                new_ctrs = ev.blue_counters if side == "BLUE" else ev.red_counters
                old_ctrs = baseline.blue_counters if side == "BLUE" else baseline.red_counters
                added_ctrs = [s for s in new_ctrs if s not in old_ctrs]
                if added_syns:
                    reasons.append(f"Synergy: {added_syns[0]}")
                if added_ctrs:
                    reasons.append(f"Counter: {added_ctrs[0]}")
                if len(c.roles) >= 2:
                    reasons.append(f"Flex {'/'.join(c.roles)}")
                if not reasons:
                    reasons.append(f"{c.damage} {c.roles[0]} meta anchor (engage {c.engage}/10)")

                scored.append(
                    PickRecommendation(
                        champion_id=c.id,
                        champion_name=c.name,
                        roles=c.roles,
                        action="PICK",
                        side=side,
                        delta_win_prob_pct=delta_pct,
                        projected_side_win_prob_pct=round(proj_prob * 100.0, 2),
                        rationale=" · ".join(reasons[:2]),
                        is_flex=len(c.roles) >= 2,
                    )
                )
        else:
            # BAN: rank champions that would give the OPPONENT the biggest positive swing if picked
            opp_side = "RED" if side == "BLUE" else "BLUE"
            opp_picks = state.red_picks if side == "BLUE" else state.blue_picks
            opp_needed = set(self.missing_roles(opp_picks))
            opp_base_prob = baseline.red_win_prob if side == "BLUE" else baseline.blue_win_prob
            for c in candidates:
                if opp_needed and not (set(c.roles) & opp_needed):
                    continue
                hyp_blue = list(state.blue_picks) + ([c.id] if opp_side == "BLUE" else [])
                hyp_red = list(state.red_picks) + ([c.id] if opp_side == "RED" else [])
                ev = self.evaluate_draft(hyp_blue, hyp_red)
                opp_gain_pct = round(((ev.blue_win_prob if opp_side == "BLUE" else ev.red_win_prob) - opp_base_prob) * 100.0, 2)
                scored.append(
                    PickRecommendation(
                        champion_id=c.id,
                        champion_name=c.name,
                        roles=c.roles,
                        action="BAN",
                        side=side,
                        delta_win_prob_pct=opp_gain_pct,
                        projected_side_win_prob_pct=round(base_side_prob * 100.0, 2),
                        rationale=f"Denies +{opp_gain_pct:.2f}% opponent EV ({'/'.join(c.roles)} · {c.damage})",
                        is_flex=len(c.roles) >= 2,
                    )
                )

        scored.sort(key=lambda r: (-r.delta_win_prob_pct, -int(r.is_flex), r.champion_id))
        return scored[:top_k]

    def role_pool_status(self, fearless_locked: Iterable[str]) -> Dict[str, Dict[str, int]]:
        """Return remaining vs locked pro-meta champion counts per role across a Fearless series."""
        locked_set = set(fearless_locked)
        out: Dict[str, Dict[str, int]] = {}
        for role in ROLES:
            role_champs = [c for c in self.champions.values() if role in c.roles]
            locked_cnt = sum(1 for c in role_champs if c.id in locked_set)
            out[role] = {
                "total": len(role_champs),
                "locked": locked_cnt,
                "remaining": len(role_champs) - locked_cnt,
            }
        return out
