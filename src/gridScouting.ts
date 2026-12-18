import sampleGridRaw from '../data/sample_grid_series.json';

export const GRID_OPEN_ACCESS_GRAPHQL = 'https://api-op.grid.gg/live-data-feed/series-state/graphql';

export interface NormalizedPlayer {
  nickname: string;
  role: string;
  championId: string;
  gold: number;
  kills: number;
  deaths: number;
  assists: number;
}

export interface NormalizedTeamGame {
  name: string;
  side: string;
  totalGold: number;
  goldAt15m: number;
  firstDragon: boolean;
  firstBaron: boolean;
  bans: string[];
  dragons: number;
  barons: number;
  towers: number;
  voidgrubs: number;
  players: NormalizedPlayer[];
}

export interface NormalizedGame {
  id: string;
  durationSec: number;
  finished: boolean;
  winner: string;
  teams: [NormalizedTeamGame, NormalizedTeamGame];
}

export interface NormalizedSeries {
  id: string;
  tournament: string;
  format: string;
  games: NormalizedGame[];
}

export interface TeamMacroReport {
  teamName: string;
  gamesPlayed: number;
  wins: number;
  winRatePct: number;
  avgGoldDiff15m: number;
  firstDragonRatePct: number;
  firstBaronRatePct: number;
  avgDragons: number;
  avgVoidgrubs: number;
  avgTowers: number;
  earlyGameWinRatePct: number;
  lateGameWinRatePct: number;
  championPoolEntropy: number;
  macroArchetype: string;
  topPriorityPicks: [string, number][];
  mostBannedAgainst: [string, number][];
}

function round1(x: number): number {
  const v = Math.round(x * 10) / 10;
  return v === 0 ? 0 : v;
}

function round2(x: number): number {
  const v = Math.round(x * 100) / 100;
  return v === 0 ? 0 : v;
}

function extractSeriesList(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) {
    return payload.filter((s): s is Record<string, unknown> => !!s && typeof s === 'object' && Array.isArray((s as any).games));
  }
  if (!payload || typeof payload !== 'object') {
    throw new Error('GRID payload must be a JSON object or array of series.');
  }
  const obj = payload as Record<string, unknown>;
  if (obj.data && typeof obj.data === 'object') {
    const inner = obj.data as Record<string, unknown>;
    if (Array.isArray(inner.series)) return inner.series as Record<string, unknown>[];
    if (inner.series && typeof inner.series === 'object') return [inner.series as Record<string, unknown>];
    if (inner.seriesState && typeof inner.seriesState === 'object') return [inner.seriesState as Record<string, unknown>];
  }
  if (Array.isArray(obj.series)) return obj.series as Record<string, unknown>[];
  if (obj.series && typeof obj.series === 'object') return [obj.series as Record<string, unknown>];
  if (Array.isArray(obj.games)) return [obj];
  throw new Error('Unrecognized GRID Series State structure: missing `games` or `series`.');
}

function readObjCount(node: unknown): number {
  if (node && typeof node === 'object' && 'count' in node) {
    return Math.trunc(Number((node as Record<string, unknown>).count) || 0);
  }
  return Math.trunc(Number(node) || 0);
}

export function parseGridSeriesPayload(payload: unknown): NormalizedSeries[] {
  const rawSeries = extractSeriesList(payload);
  if (!rawSeries.length) throw new Error('No valid GRID series found in payload.');

  const normalized: NormalizedSeries[] = [];
  rawSeries.forEach((s, idx) => {
    const games = Array.isArray(s.games) ? (s.games as Record<string, unknown>[]) : [];
    const normGames: NormalizedGame[] = [];

    games.forEach((g, gIdx) => {
      const teams = Array.isArray(g.teams) ? (g.teams as Record<string, unknown>[]) : [];
      if (teams.length !== 2) return;

      const normTeams = teams.map((t) => {
        const obj = (t.objectives && typeof t.objectives === 'object' ? t.objectives : {}) as Record<string, unknown>;
        const dragons = readObjCount(obj.dragons);
        const barons = readObjCount(obj.barons);
        const towers = readObjCount(obj.towers);
        const voidgrubs = readObjCount(obj.voidgrubs);
        const bansRaw = Array.isArray(t.bans) ? t.bans : [];
        const bans = bansRaw.map((b) =>
          b && typeof b === 'object'
            ? String((b as Record<string, unknown>).championId ?? (b as Record<string, unknown>).name ?? b)
            : String(b),
        );
        const playersRaw = Array.isArray(t.players) ? (t.players as Record<string, unknown>[]) : [];
        const players: NormalizedPlayer[] = playersRaw.map((p) => {
          const ch = p.character && typeof p.character === 'object' ? (p.character as Record<string, unknown>).name : undefined;
          return {
            nickname: String(p.nickname ?? p.name ?? 'Player'),
            role: String(p.role ?? 'FLEX').toUpperCase(),
            championId: String(p.championId ?? ch ?? 'Unknown'),
            gold: Math.trunc(Number(p.gold) || 0),
            kills: Math.trunc(Number(p.kills) || 0),
            deaths: Math.trunc(Number(p.deaths) || 0),
            assists: Math.trunc(Number(p.assists) || 0),
          };
        });
        const totalGold = Math.trunc(Number(t.totalGold) || 0);
        return {
          name: String(t.name ?? 'Team'),
          side: String(t.side ?? 'BLUE').toUpperCase(),
          totalGold,
          goldAt15m: Math.trunc(Number(t.goldAt15m ?? totalGold) || 0),
          firstDragon: t.firstDragon !== undefined ? Boolean(t.firstDragon) : dragons > 0,
          firstBaron: t.firstBaron !== undefined ? Boolean(t.firstBaron) : barons > 0,
          bans,
          dragons,
          barons,
          towers,
          voidgrubs,
          players,
        };
      }) as [NormalizedTeamGame, NormalizedTeamGame];

      const winner = g.winner
        ? String(g.winner)
        : normTeams[0].totalGold >= normTeams[1].totalGold
          ? normTeams[0].name
          : normTeams[1].name;

      normGames.push({
        id: String(g.id ?? `g${gIdx + 1}`),
        durationSec: Math.trunc(Number(g.durationSec) || 1900),
        finished: g.finished !== undefined ? Boolean(g.finished) : true,
        winner,
        teams: normTeams,
      });
    });

    if (normGames.length) {
      normalized.push({
        id: String(s.id ?? `series-${idx + 1}`),
        tournament: String(s.tournament ?? 'Imported GRID Series'),
        format: String(s.format ?? 'Bo3'),
        games: normGames,
      });
    }
  });

  if (!normalized.length) throw new Error('GRID payload contained no games with 2 valid teams.');
  return normalized;
}

export function loadSampleGridSeries(): NormalizedSeries[] {
  return parseGridSeriesPayload(sampleGridRaw);
}

function shannonEntropy(counts: Map<string, number>): number {
  let total = 0;
  for (const v of counts.values()) total += v;
  if (total === 0) return 0;
  let entropy = 0;
  for (const cnt of counts.values()) {
    if (cnt > 0) {
      const p = cnt / total;
      entropy -= p * Math.log2(p);
    }
  }
  return round2(entropy);
}

export function summarizeTeams(seriesList: readonly NormalizedSeries[]): TeamMacroReport[] {
  interface Bucket {
    games: number;
    wins: number;
    gd15Sum: number;
    firstDrag: number;
    firstBaron: number;
    dragons: number;
    voidgrubs: number;
    towers: number;
    earlyGames: number;
    earlyWins: number;
    lateGames: number;
    lateWins: number;
    picks: Map<string, number>;
    bannedAgainst: Map<string, number>;
  }
  const buckets = new Map<string, Bucket>();

  for (const series of seriesList) {
    for (const game of series.games) {
      const [t0, t1] = game.teams;
      const isEarly = game.durationSec < 1920;
      for (const [team, opp] of [
        [t0, t1],
        [t1, t0],
      ] as const) {
        let b = buckets.get(team.name);
        if (!b) {
          b = {
            games: 0,
            wins: 0,
            gd15Sum: 0,
            firstDrag: 0,
            firstBaron: 0,
            dragons: 0,
            voidgrubs: 0,
            towers: 0,
            earlyGames: 0,
            earlyWins: 0,
            lateGames: 0,
            lateWins: 0,
            picks: new Map(),
            bannedAgainst: new Map(),
          };
          buckets.set(team.name, b);
        }
        const won = game.winner === team.name;
        b.games += 1;
        b.wins += won ? 1 : 0;
        b.gd15Sum += team.goldAt15m - opp.goldAt15m;
        b.firstDrag += team.firstDragon ? 1 : 0;
        b.firstBaron += team.firstBaron ? 1 : 0;
        b.dragons += team.dragons;
        b.voidgrubs += team.voidgrubs;
        b.towers += team.towers;
        if (isEarly) {
          b.earlyGames += 1;
          b.earlyWins += won ? 1 : 0;
        } else {
          b.lateGames += 1;
          b.lateWins += won ? 1 : 0;
        }
        for (const p of team.players) {
          b.picks.set(p.championId, (b.picks.get(p.championId) ?? 0) + 1);
        }
        for (const banId of opp.bans) {
          b.bannedAgainst.set(banId, (b.bannedAgainst.get(banId) ?? 0) + 1);
        }
      }
    }
  }

  const reports: TeamMacroReport[] = [];
  for (const [teamName, b] of buckets.entries()) {
    const g = b.games;
    const avgGd15 = round1(b.gd15Sum / g);
    const avgGrubs = round2(b.voidgrubs / g);
    const avgDrags = round2(b.dragons / g);
    const earlyWr = b.earlyGames ? round1((b.earlyWins / b.earlyGames) * 100) : 0;
    const lateWr = b.lateGames ? round1((b.lateWins / b.lateGames) * 100) : 0;

    let macroArchetype = 'Reactive Mid-Game Counterpunch';
    if (avgGrubs >= 3.5 && avgGd15 > 500) macroArchetype = 'Early Voidgrub / Snowball Tempo';
    else if (avgDrags >= 2.5 && lateWr >= earlyWr) macroArchetype = 'Dragon-Soul Late Scaling';
    else if (avgGd15 > 0) macroArchetype = 'Balanced Skirmish Control';

    const sortDesc = (m: Map<string, number>): [string, number][] =>
      [...m.entries()]
        .sort((a, c) => (c[1] !== a[1] ? c[1] - a[1] : a[0].localeCompare(c[0])))
        .slice(0, 5);

    reports.push({
      teamName,
      gamesPlayed: g,
      wins: b.wins,
      winRatePct: round1((b.wins / g) * 100),
      avgGoldDiff15m: avgGd15,
      firstDragonRatePct: round1((b.firstDrag / g) * 100),
      firstBaronRatePct: round1((b.firstBaron / g) * 100),
      avgDragons: avgDrags,
      avgVoidgrubs: avgGrubs,
      avgTowers: round2(b.towers / g),
      earlyGameWinRatePct: earlyWr,
      lateGameWinRatePct: lateWr,
      championPoolEntropy: shannonEntropy(b.picks),
      macroArchetype,
      topPriorityPicks: sortDesc(b.picks),
      mostBannedAgainst: sortDesc(b.bannedAgainst),
    });
  }

  reports.sort((a, b) => {
    if (b.gamesPlayed !== a.gamesPlayed) return b.gamesPlayed - a.gamesPlayed;
    if (b.winRatePct !== a.winRatePct) return b.winRatePct - a.winRatePct;
    return a.teamName.localeCompare(b.teamName);
  });
  return reports;
}

export async function fetchLiveGridSeriesState(params: {
  seriesId: string;
  apiKey: string;
  endpoint?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; series?: NormalizedSeries[]; error?: string }> {
  const key = params.apiKey.trim();
  const id = params.seriesId.trim();
  if (!key || !id) return { ok: false, error: 'Provide both a GRID series ID and your GRID x-api-key.' };

  const query = `query LoLSeriesState($seriesId: ID!) {
    seriesState(id: $seriesId) {
      id
      games {
        id
        finished
        teams {
          name
          side
          totalGold
          bans { championId }
          objectives { dragons { count } barons { count } towers { count } }
          players { nickname championId gold kills deaths assists }
        }
      }
    }
  }`;

  const fetchFn = params.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(params.endpoint ?? GRID_OPEN_ACCESS_GRAPHQL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key },
      body: JSON.stringify({ query, variables: { seriesId: id } }),
    });
    const text = await res.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : null;
    } catch {
      parsed = null;
    }
    if (!res.ok) {
      const msg = typeof parsed?.message === 'string' ? parsed.message : text.slice(0, 140) || `HTTP ${res.status}`;
      return { ok: false, error: `GRID API HTTP ${res.status}: ${msg}` };
    }
    if (parsed && Array.isArray(parsed.errors) && parsed.errors.length > 0) {
      const firstErr = parsed.errors[0] as Record<string, unknown>;
      return { ok: false, error: `GRID GraphQL error: ${String(firstErr.message ?? 'unknown error')}` };
    }
    return { ok: true, series: parseGridSeriesPayload(parsed) };
  } catch (err) {
    return { ok: false, error: `GRID network error: ${err instanceof Error ? err.message : String(err)}` };
  }
}
