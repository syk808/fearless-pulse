import championsRaw from '../data/champions.json';

export type Role = 'TOP' | 'JGL' | 'MID' | 'BOT' | 'SUP';
export type Side = 'BLUE' | 'RED';
export type DraftActionType = 'BAN' | 'PICK';
export type DamageType = 'AD' | 'AP' | 'MIXED';
export type SeriesFormat = 'Bo3' | 'Bo5';

export const ROLES: readonly Role[] = ['TOP', 'JGL', 'MID', 'BOT', 'SUP'];

export const PRO_DRAFT_SEQUENCE: readonly { side: Side; action: DraftActionType }[] = [
  { side: 'BLUE', action: 'BAN' },
  { side: 'RED', action: 'BAN' },
  { side: 'BLUE', action: 'BAN' },
  { side: 'RED', action: 'BAN' },
  { side: 'BLUE', action: 'BAN' },
  { side: 'RED', action: 'BAN' },
  { side: 'BLUE', action: 'PICK' },
  { side: 'RED', action: 'PICK' },
  { side: 'RED', action: 'PICK' },
  { side: 'BLUE', action: 'PICK' },
  { side: 'BLUE', action: 'PICK' },
  { side: 'RED', action: 'PICK' },
  { side: 'RED', action: 'BAN' },
  { side: 'BLUE', action: 'BAN' },
  { side: 'RED', action: 'BAN' },
  { side: 'BLUE', action: 'BAN' },
  { side: 'RED', action: 'PICK' },
  { side: 'BLUE', action: 'PICK' },
  { side: 'BLUE', action: 'PICK' },
  { side: 'RED', action: 'PICK' },
];

export const BLUE_SIDE_PRIOR_LOGIT = 0.08;

export interface Champion {
  id: string;
  name: string;
  roles: Role[];
  damage: DamageType;
  engage: number;
  frontline: number;
  scaling: number;
  early: number;
  poke: number;
  baseRating: number;
}

export interface SynergyEdge {
  a: string;
  b: string;
  bonus: number;
  tag: string;
}

export interface CounterEdge {
  winner: string;
  loser: string;
  bonus: number;
  reason: string;
}

export interface DraftState {
  seriesFormat: SeriesFormat;
  gameNumber: number;
  blueTeam: string;
  redTeam: string;
  fearlessLocked: string[];
  blueBans: string[];
  redBans: string[];
  bluePicks: string[];
  redPicks: string[];
  stepIndex: number;
}

export interface WinProbBreakdown {
  blueWinProb: number;
  redWinProb: number;
  totalLogit: number;
  sidePriorLogit: number;
  baseDeltaLogit: number;
  synergyDeltaLogit: number;
  counterDeltaLogit: number;
  compBalanceDeltaLogit: number;
  blueSynergies: string[];
  redSynergies: string[];
  blueCounters: string[];
  redCounters: string[];
  blueFlexPicks: string[];
  redFlexPicks: string[];
  blueCompWarnings: string[];
  redCompWarnings: string[];
}

export interface PickRecommendation {
  championId: string;
  championName: string;
  roles: Role[];
  action: DraftActionType;
  side: Side;
  deltaWinProbPct: number;
  projectedSideWinProbPct: number;
  rationale: string;
  isFlex: boolean;
}

export interface RolePoolStat {
  total: number;
  locked: number;
  remaining: number;
}

export const CHAMPIONS: readonly Champion[] = championsRaw.champions as Champion[];
export const CHAMPION_MAP: ReadonlyMap<string, Champion> = new Map(CHAMPIONS.map((c) => [c.id, c]));
export const SYNERGIES: readonly SynergyEdge[] = championsRaw.synergies as SynergyEdge[];
export const COUNTERS: readonly CounterEdge[] = championsRaw.counters as CounterEdge[];

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

function roundHalfUp(x: number, ndigits: number): number {
  const factor = 10 ** ndigits;
  const v = Math.floor(x * factor + 0.5) / factor;
  return v === 0 ? 0 : v;
}

function cmpCodepoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function createInitialDraft(params?: {
  seriesFormat?: SeriesFormat;
  blueTeam?: string;
  redTeam?: string;
  fearlessLocked?: string[];
  gameNumber?: number;
}): DraftState {
  return {
    seriesFormat: params?.seriesFormat ?? 'Bo5',
    gameNumber: params?.gameNumber ?? 1,
    blueTeam: params?.blueTeam ?? 'Cloud9 Benchmark',
    redTeam: params?.redTeam ?? 'Apex Tempo',
    fearlessLocked: [...(params?.fearlessLocked ?? [])],
    blueBans: [],
    redBans: [],
    bluePicks: [],
    redPicks: [],
    stepIndex: 0,
  };
}

export function getUnavailableIds(state: DraftState): Set<string> {
  return new Set([
    ...state.fearlessLocked,
    ...state.blueBans,
    ...state.redBans,
    ...state.bluePicks,
    ...state.redPicks,
  ]);
}

export function getNextTurn(state: DraftState): { side: Side; action: DraftActionType } | null {
  if (state.stepIndex >= PRO_DRAFT_SEQUENCE.length) return null;
  return PRO_DRAFT_SEQUENCE[state.stepIndex];
}

export function applyDraftAction(state: DraftState, championId: string): DraftState {
  const turn = getNextTurn(state);
  if (!turn) throw new Error('Draft is already complete (20/20 steps).');
  if (!CHAMPION_MAP.has(championId)) throw new Error(`Unknown champion id: ${championId}`);
  if (getUnavailableIds(state).has(championId)) {
    throw new Error(`Champion ${championId} is unavailable (banned, picked, or Fearless-locked).`);
  }

  const next: DraftState = {
    ...state,
    fearlessLocked: [...state.fearlessLocked],
    blueBans: [...state.blueBans],
    redBans: [...state.redBans],
    bluePicks: [...state.bluePicks],
    redPicks: [...state.redPicks],
    stepIndex: state.stepIndex + 1,
  };
  if (turn.action === 'BAN') {
    if (turn.side === 'BLUE') next.blueBans.push(championId);
    else next.redBans.push(championId);
  } else {
    if (turn.side === 'BLUE') next.bluePicks.push(championId);
    else next.redPicks.push(championId);
  }
  return next;
}

export function advanceFearlessGame(completed: DraftState, swapSides = true): DraftState {
  const maxGames = completed.seriesFormat === 'Bo3' ? 3 : 5;
  if (completed.gameNumber >= maxGames) {
    throw new Error(`Series format ${completed.seriesFormat} already at final game ${maxGames}.`);
  }
  if (completed.bluePicks.length < 5 || completed.redPicks.length < 5) {
    throw new Error('Complete all 10 picks before locking a Fearless game.');
  }
  const locked = [...completed.fearlessLocked];
  for (const cid of [...completed.bluePicks, ...completed.redPicks]) {
    if (!locked.includes(cid)) locked.push(cid);
  }
  return createInitialDraft({
    seriesFormat: completed.seriesFormat,
    gameNumber: completed.gameNumber + 1,
    blueTeam: swapSides ? completed.redTeam : completed.blueTeam,
    redTeam: swapSides ? completed.blueTeam : completed.redTeam,
    fearlessLocked: locked,
  });
}

export function roleCoverage(picks: readonly string[]): Set<Role> {
  const champs = picks.map((id) => {
    const c = CHAMPION_MAP.get(id);
    if (!c) throw new Error(`Unknown champion id: ${id}`);
    return c;
  });
  let best = new Set<Role>();
  const target = Math.min(champs.length, ROLES.length);

  function backtrack(idx: number, used: Set<Role>) {
    if (used.size > best.size) best = new Set(used);
    if (idx === champs.length || best.size === target) return;
    for (const r of champs[idx].roles) {
      if (!used.has(r)) {
        used.add(r);
        backtrack(idx + 1, used);
        used.delete(r);
      }
    }
    backtrack(idx + 1, used);
  }

  backtrack(0, new Set());
  return best;
}

export function missingRoles(picks: readonly string[]): Role[] {
  const covered = roleCoverage(picks);
  return ROLES.filter((r) => !covered.has(r));
}

function compBalanceScore(picks: readonly string[]): { score: number; warnings: string[] } {
  if (!picks.length) return { score: 0, warnings: [] };
  const champs = picks.map((id) => CHAMPION_MAP.get(id)!);
  let score = 0;
  const warnings: string[] = [];

  // 1. Pick Phase 1 flex-concealment bonus (retained smoothly across picks 1..5)
  const phase1Flex = champs.slice(0, 3).filter((c) => c.roles.length >= 2).length;
  score += 0.03 * phase1Flex;

  // 2. Role feasibility check (triggers immediately from 2+ picks)
  if (picks.length >= 2) {
    const covered = roleCoverage(picks);
    if (covered.size < picks.length) {
      score -= 0.25 * (picks.length - covered.size);
      warnings.push('Duplicate role overlap reduces lane efficiency');
    }
  }

  // 3. Damage diversity & engage/frontline floors (4+ picks)
  if (picks.length >= 4) {
    const apWeight = champs.reduce((acc, c) => acc + (c.damage === 'AP' ? 1 : c.damage === 'MIXED' ? 0.5 : 0), 0);
    const adWeight = champs.reduce((acc, c) => acc + (c.damage === 'AD' ? 1 : c.damage === 'MIXED' ? 0.5 : 0), 0);
    if (apWeight < 1) {
      score -= 0.16;
      warnings.push('Low magic damage (easy armor stacking)');
    } else if (adWeight < 1) {
      score -= 0.16;
      warnings.push('Low physical DPS (easy MR stacking)');
    } else {
      score += 0.05;
    }

    const maxEngage = Math.max(...champs.map((c) => c.engage));
    const maxFrontline = Math.max(...champs.map((c) => c.frontline));
    if (maxEngage < 7) {
      score -= 0.12;
      warnings.push('Weak primary engage (hard to force Baron/Dragon setups)');
    }
    if (maxFrontline < 7) {
      score -= 0.12;
      warnings.push('Fragile frontline (vulnerable to dive & poke)');
    }
    if (maxEngage >= 8 && maxFrontline >= 8) {
      score += 0.06;
    }
  }

  return { score, warnings };
}

export function evaluateDraft(bluePicks: readonly string[], redPicks: readonly string[]): WinProbBreakdown {
  const blueSet = new Set(bluePicks);
  const redSet = new Set(redPicks);
  let overlap = false;
  for (const id of blueSet) {
    if (redSet.has(id)) {
      overlap = true;
      break;
    }
  }
  if (blueSet.size !== bluePicks.length || redSet.size !== redPicks.length || overlap) {
    throw new Error('Duplicate champion detected within or across Blue/Red picks.');
  }

  const blueChamps = bluePicks.map((id) => {
    const c = CHAMPION_MAP.get(id);
    if (!c) throw new Error(`Unknown champion id: ${id}`);
    return c;
  });
  const redChamps = redPicks.map((id) => {
    const c = CHAMPION_MAP.get(id);
    if (!c) throw new Error(`Unknown champion id: ${id}`);
    return c;
  });

  const baseDelta =
    blueChamps.reduce((s, c) => s + c.baseRating, 0) - redChamps.reduce((s, c) => s + c.baseRating, 0);

  let synBlue = 0;
  let synRed = 0;
  const blueSynergies: string[] = [];
  const redSynergies: string[] = [];
  for (const edge of SYNERGIES) {
    if (blueSet.has(edge.a) && blueSet.has(edge.b)) {
      synBlue += edge.bonus;
      blueSynergies.push(`${edge.a}+${edge.b} (${edge.tag})`);
    }
    if (redSet.has(edge.a) && redSet.has(edge.b)) {
      synRed += edge.bonus;
      redSynergies.push(`${edge.a}+${edge.b} (${edge.tag})`);
    }
  }
  const synDelta = synBlue - synRed;

  let ctrBlue = 0;
  let ctrRed = 0;
  const blueCounters: string[] = [];
  const redCounters: string[] = [];
  for (const edge of COUNTERS) {
    if (blueSet.has(edge.winner) && redSet.has(edge.loser)) {
      ctrBlue += edge.bonus;
      blueCounters.push(`${edge.winner}>${edge.loser} (${edge.reason})`);
    }
    if (redSet.has(edge.winner) && blueSet.has(edge.loser)) {
      ctrRed += edge.bonus;
      redCounters.push(`${edge.winner}>${edge.loser} (${edge.reason})`);
    }
  }
  const ctrDelta = ctrBlue - ctrRed;

  const compBlue = compBalanceScore(bluePicks);
  const compRed = compBalanceScore(redPicks);
  const compDelta = compBlue.score - compRed.score;

  const totalLogit = BLUE_SIDE_PRIOR_LOGIT + baseDelta + synDelta + ctrDelta + compDelta;
  const blueWinProb = roundHalfUp(sigmoid(totalLogit), 4);
  const redWinProb = roundHalfUp(1 - blueWinProb, 4);

  return {
    blueWinProb,
    redWinProb,
    totalLogit: roundHalfUp(totalLogit, 4),
    sidePriorLogit: roundHalfUp(BLUE_SIDE_PRIOR_LOGIT, 4),
    baseDeltaLogit: roundHalfUp(baseDelta, 4),
    synergyDeltaLogit: roundHalfUp(synDelta, 4),
    counterDeltaLogit: roundHalfUp(ctrDelta, 4),
    compBalanceDeltaLogit: roundHalfUp(compDelta, 4),
    blueSynergies,
    redSynergies,
    blueCounters,
    redCounters,
    blueFlexPicks: blueChamps.filter((c) => c.roles.length >= 2).map((c) => c.name),
    redFlexPicks: redChamps.filter((c) => c.roles.length >= 2).map((c) => c.name),
    blueCompWarnings: compBlue.warnings,
    redCompWarnings: compRed.warnings,
  };
}

function compatibleCandidates(existingPicks: readonly string[], candidates: readonly Champion[]): readonly Champion[] {
  const baseCov = roleCoverage(existingPicks).size;
  if (baseCov >= ROLES.length) return candidates;
  const compatible = candidates.filter((c) => roleCoverage([...existingPicks, c.id]).size > baseCov);
  return compatible.length ? compatible : candidates;
}

export function recommendNext(state: DraftState, topK = 5): PickRecommendation[] {
  const turn = getNextTurn(state);
  if (!turn) return [];
  const unavailable = getUnavailableIds(state);
  const candidates = CHAMPIONS.filter((c) => !unavailable.has(c.id));
  if (!candidates.length) return [];

  const baseline = evaluateDraft(state.bluePicks, state.redPicks);
  const baseSideProb = turn.side === 'BLUE' ? baseline.blueWinProb : baseline.redWinProb;
  const scored: PickRecommendation[] = [];

  if (turn.action === 'PICK') {
    const ownPicks = turn.side === 'BLUE' ? state.bluePicks : state.redPicks;
    const pool = compatibleCandidates(ownPicks, candidates);
    for (const c of pool) {
      const newBlue = turn.side === 'BLUE' ? [...state.bluePicks, c.id] : state.bluePicks;
      const newRed = turn.side === 'RED' ? [...state.redPicks, c.id] : state.redPicks;
      const ev = evaluateDraft(newBlue, newRed);
      const projProb = turn.side === 'BLUE' ? ev.blueWinProb : ev.redWinProb;
      const deltaPct = roundHalfUp((projProb - baseSideProb) * 100, 2);

      const reasons: string[] = [];
      const newSyns = turn.side === 'BLUE' ? ev.blueSynergies : ev.redSynergies;
      const oldSyns = turn.side === 'BLUE' ? baseline.blueSynergies : baseline.redSynergies;
      const addedSyns = newSyns.filter((s) => !oldSyns.includes(s));
      const newCtrs = turn.side === 'BLUE' ? ev.blueCounters : ev.redCounters;
      const oldCtrs = turn.side === 'BLUE' ? baseline.blueCounters : baseline.redCounters;
      const addedCtrs = newCtrs.filter((s) => !oldCtrs.includes(s));

      if (addedSyns.length) reasons.push(`Synergy: ${addedSyns[0]}`);
      if (addedCtrs.length) reasons.push(`Counter: ${addedCtrs[0]}`);
      if (c.roles.length >= 2) reasons.push(`Flex ${c.roles.join('/')}`);
      if (!reasons.length) reasons.push(`${c.damage} ${c.roles[0]} meta anchor (engage ${c.engage}/10)`);

      scored.push({
        championId: c.id,
        championName: c.name,
        roles: c.roles,
        action: 'PICK',
        side: turn.side,
        deltaWinProbPct: deltaPct,
        projectedSideWinProbPct: roundHalfUp(projProb * 100, 2),
        rationale: reasons.slice(0, 2).join(' · '),
        isFlex: c.roles.length >= 2,
      });
    }
  } else {
    const oppSide: Side = turn.side === 'BLUE' ? 'RED' : 'BLUE';
    const oppPicks = turn.side === 'BLUE' ? state.redPicks : state.bluePicks;
    const oppBaseProb = turn.side === 'BLUE' ? baseline.redWinProb : baseline.blueWinProb;
    const pool = compatibleCandidates(oppPicks, candidates);

    for (const c of pool) {
      const hypBlue = oppSide === 'BLUE' ? [...state.bluePicks, c.id] : state.bluePicks;
      const hypRed = oppSide === 'RED' ? [...state.redPicks, c.id] : state.redPicks;
      const ev = evaluateDraft(hypBlue, hypRed);
      const oppProj = oppSide === 'BLUE' ? ev.blueWinProb : ev.redWinProb;
      const oppGainPct = roundHalfUp((oppProj - oppBaseProb) * 100, 2);
      const banRationale =
        oppGainPct >= 0
          ? `Denies +${oppGainPct.toFixed(2)}% opponent EV (${c.roles.join('/')} · ${c.damage})`
          : `Low-threat ban (${oppGainPct.toFixed(2)}% opp EV · ${c.roles.join('/')} · ${c.damage})`;
      scored.push({
        championId: c.id,
        championName: c.name,
        roles: c.roles,
        action: 'BAN',
        side: turn.side,
        deltaWinProbPct: oppGainPct,
        projectedSideWinProbPct: roundHalfUp(baseSideProb * 100, 2),
        rationale: banRationale,
        isFlex: c.roles.length >= 2,
      });
    }
  }

  scored.sort((a, b) => {
    if (b.deltaWinProbPct !== a.deltaWinProbPct) return b.deltaWinProbPct - a.deltaWinProbPct;
    if (Number(b.isFlex) !== Number(a.isFlex)) return Number(b.isFlex) - Number(a.isFlex);
    return cmpCodepoint(a.championId, b.championId);
  });
  return scored.slice(0, topK);
}

export function rolePoolStatus(fearlessLocked: readonly string[]): Record<Role, RolePoolStat> {
  const lockedSet = new Set(fearlessLocked);
  const out = {} as Record<Role, RolePoolStat>;
  for (const role of ROLES) {
    const roleChamps = CHAMPIONS.filter((c) => c.roles.includes(role));
    const locked = roleChamps.filter((c) => lockedSet.has(c.id)).length;
    out[role] = { total: roleChamps.length, locked, remaining: roleChamps.length - locked };
  }
  return out;
}

export function exportCoachBriefMarkdown(state: DraftState, breakdown: WinProbBreakdown): string {
  const nameOf = (id: string) => CHAMPION_MAP.get(id)?.name ?? id;
  const lines = [
    `# FearlessPulse Coach Prep Brief — ${state.seriesFormat} Game ${state.gameNumber}`,
    '',
    `- **Blue Side (${state.blueTeam})**: **${(breakdown.blueWinProb * 100).toFixed(1)}%** win prob`,
    `- **Red Side (${state.redTeam})**: **${(breakdown.redWinProb * 100).toFixed(1)}%** win prob`,
    `- **Fearless Locked (${state.fearlessLocked.length})**: ${state.fearlessLocked.map(nameOf).join(', ') || 'None'}`,
    '',
    `## Draft Board`,
    `- **Blue Bans**: ${state.blueBans.map(nameOf).join(', ') || '—'}`,
    `- **Red Bans**: ${state.redBans.map(nameOf).join(', ') || '—'}`,
    `- **Blue Picks**: ${state.bluePicks.map(nameOf).join(', ') || '—'}`,
    `- **Red Picks**: ${state.redPicks.map(nameOf).join(', ') || '—'}`,
    '',
    `## Explainable Log-Odds Decomposition`,
    `- Side Prior: ${breakdown.sidePriorLogit >= 0 ? '+' : ''}${breakdown.sidePriorLogit.toFixed(4)}`,
    `- Base Meta Delta: ${breakdown.baseDeltaLogit >= 0 ? '+' : ''}${breakdown.baseDeltaLogit.toFixed(4)}`,
    `- Duo Synergy Delta: ${breakdown.synergyDeltaLogit >= 0 ? '+' : ''}${breakdown.synergyDeltaLogit.toFixed(4)}`,
    `- Counter Matchup Delta: ${breakdown.counterDeltaLogit >= 0 ? '+' : ''}${breakdown.counterDeltaLogit.toFixed(4)}`,
    `- Comp Balance Delta: ${breakdown.compBalanceDeltaLogit >= 0 ? '+' : ''}${breakdown.compBalanceDeltaLogit.toFixed(4)}`,
    '',
    `## Active Synergies & Counters`,
    `- **Blue Synergies**: ${breakdown.blueSynergies.join('; ') || 'None'}`,
    `- **Red Synergies**: ${breakdown.redSynergies.join('; ') || 'None'}`,
    `- **Blue Counters**: ${breakdown.blueCounters.join('; ') || 'None'}`,
    `- **Red Counters**: ${breakdown.redCounters.join('; ') || 'None'}`,
    `- **Blue Warnings**: ${breakdown.blueCompWarnings.join('; ') || 'None'}`,
    `- **Red Warnings**: ${breakdown.redCompWarnings.join('; ') || 'None'}`,
  ];
  return lines.join('\n');
}
