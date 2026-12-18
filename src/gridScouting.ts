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
  goldAt15m: number | null;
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
  avgGoldDiff15m: number | null;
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

function roundHalfUp(x: number, ndigits: number): number {
  const factor = 10 ** ndigits;
  const v = Math.floor(x * factor + 0.5) / factor;
  return v === 0 ? 0 : v;
}

function cmpCodepoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function safeOptInt(val: unknown): number | null {
  if (val === null || val === undefined || typeof val === 'boolean') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? Math.trunc(val) : null;
  if (typeof val === 'string') {
    const s = val.trim();
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  }
  return null;
}

function safeInt(val: unknown, fallback = 0): number {
  const parsed = safeOptInt(val);
  return parsed === null ? fallback : parsed;
}

function extractSeriesList(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) {
    return payload.filter((s): s is Record<string, unknown> => isRecord(s) && Array.isArray(s.games));
  }
  if (!isRecord(payload)) {
    throw new Error('GRID payload must be a JSON object or array of series.');
  }
  if (isRecord(payload.data)) {
    const inner = payload.data;
    if (Array.isArray(inner.series)) return inner.series.filter(isRecord);
    if (isRecord(inner.series)) return [inner.series];
    if (isRecord(inner.seriesState)) return [inner.seriesState];
  }
  if (Array.isArray(payload.series)) return payload.series.filter(isRecord);
  if (isRecord(payload.series)) return [payload.series];
  if (Array.isArray(payload.games)) return [payload];
  throw new Error('Unrecognized GRID Series State structure: missing `games` or `series`.');
}

function parseObjectives(rawObj: unknown): {
  dragons: number;
  barons: number;
  towers: number;
  voidgrubs: number;
  firstDragon: boolean | null;
  firstBaron: boolean | null;
} {
  let dragons = 0;
  let barons = 0;
  let towers = 0;
  let voidgrubs = 0;
  let firstDragon: boolean | null = null;
  let firstBaron: boolean | null = null;

  if (Array.isArray(rawObj)) {
    for (const item of rawObj) {
      if (!isRecord(item)) continue;
      const otype = String(item.type ?? item.id ?? '').toLowerCase();
      const cnt = safeInt(item.completionCount !== undefined ? item.completionCount : item.count, 0);
      const cf = item.completedFirst;
      if (otype.includes('dragon') || otype.includes('drake')) {
        dragons += cnt;
        if (cf === true) firstDragon = true;
      } else if (otype.includes('baron') || otype.includes('nashor')) {
        barons += cnt;
        if (cf === true) firstBaron = true;
      } else if (otype.includes('tower') || otype.includes('turret')) {
        towers += cnt;
      } else if (otype.includes('grub') || otype.includes('horde')) {
        voidgrubs += cnt;
      }
    }
    return { dragons, barons, towers, voidgrubs, firstDragon, firstBaron };
  }

  if (isRecord(rawObj)) {
    const dictCnt = (key: string): number => {
      const node = rawObj[key];
      if (isRecord(node)) {
        return safeInt(node.completionCount !== undefined ? node.completionCount : node.count, 0);
      }
      return safeInt(node, 0);
    };
    dragons = dictCnt('dragons');
    barons = dictCnt('barons');
    towers = dictCnt('towers');
    voidgrubs = dictCnt('voidgrubs');
  }

  return { dragons, barons, towers, voidgrubs, firstDragon, firstBaron };
}

function extractBansFromDraftActions(draftActions: unknown, teamId: string, teamName: string): string[] {
  if (!Array.isArray(draftActions)) return [];
  const out: string[] = [];
  for (const act of draftActions) {
    if (!isRecord(act)) continue;
    const atype = String(act.type ?? act.actionType ?? '').toLowerCase();
    if (atype !== 'ban') continue;
    const drafter = isRecord(act.drafter) ? act.drafter : null;
    const dId = drafter ? String(drafter.id ?? '') : '';
    const dName = drafter ? String(drafter.name ?? '') : '';
    if ((teamId && dId === teamId) || (teamName && dName === teamName)) {
      const draftable = isRecord(act.draftable) ? act.draftable : null;
      const charObj = isRecord(act.character) ? act.character : null;
      const cname = draftable?.name ?? charObj?.name;
      if (cname) out.push(String(cname));
    }
  }
  return out;
}

export function parseGridSeriesPayload(payload: unknown): NormalizedSeries[] {
  const rawSeries = extractSeriesList(payload);
  if (!rawSeries.length) throw new Error('No valid GRID series found in payload.');

  const normalized: NormalizedSeries[] = [];
  rawSeries.forEach((s, idx) => {
    if (!isRecord(s)) return;
    const games = Array.isArray(s.games) ? s.games : [];
    const normGames: NormalizedGame[] = [];

    games.forEach((g, gIdx) => {
      if (!isRecord(g)) return;
      const rawTeams = Array.isArray(g.teams) ? g.teams : [];
      if (rawTeams.length !== 2 || !rawTeams.every(isRecord)) return;

      const draftActions = g.draftActions;
      const rawFirstDrag: (boolean | null)[] = [];
      const rawFirstBaron: (boolean | null)[] = [];
      const rawWon: (boolean | null)[] = [];

      const parsedTeams = rawTeams.map((t, tIdx): NormalizedTeamGame => {
        const obj = parseObjectives(t.objectives);
        const teamId = String(t.id ?? '');
        const teamName = String(t.name || `Team ${tIdx + 1}`);

        let bans: string[] = [];
        if (Array.isArray(t.bans)) {
          for (const b of t.bans) {
            if (b === null || b === undefined) continue;
            if (isRecord(b)) {
              const bName = b.championId ?? b.name;
              if (bName) bans.push(String(bName));
            } else {
              bans.push(String(b));
            }
          }
        }
        if (!bans.length) {
          bans = extractBansFromDraftActions(draftActions, teamId, teamName);
        }

        const players: NormalizedPlayer[] = [];
        if (Array.isArray(t.players)) {
          for (const p of t.players) {
            if (!isRecord(p)) continue;
            const charObj = isRecord(p.character) ? p.character : null;
            const charName = charObj?.name;
            const rawGold =
              p.gold !== undefined && p.gold !== null
                ? p.gold
                : p.netWorth !== undefined && p.netWorth !== null
                  ? p.netWorth
                  : p.money;
            const rawAssists = p.assists !== undefined && p.assists !== null ? p.assists : p.killAssistsGiven;
            players.push({
              nickname: String(p.nickname || p.name || 'Player'),
              role: String(p.role || 'FLEX').toUpperCase(),
              championId: String(p.championId || charName || 'Unknown'),
              gold: safeInt(rawGold, 0),
              kills: safeInt(p.kills, 0),
              deaths: safeInt(p.deaths, 0),
              assists: safeInt(rawAssists, 0),
            });
          }
        }

        const rawTotalGold =
          t.totalGold !== undefined && t.totalGold !== null
            ? t.totalGold
            : t.netWorth !== undefined && t.netWorth !== null
              ? t.netWorth
              : t.money;
        const playerGoldSum = players.reduce((acc, p) => acc + p.gold, 0);
        const totalGold = safeInt(rawTotalGold, playerGoldSum);
        const goldAt15m = safeOptInt(t.goldAt15m);

        rawFirstDrag.push(typeof t.firstDragon === 'boolean' ? t.firstDragon : obj.firstDragon);
        rawFirstBaron.push(typeof t.firstBaron === 'boolean' ? t.firstBaron : obj.firstBaron);
        rawWon.push(typeof t.won === 'boolean' ? t.won : null);

        return {
          name: teamName,
          side: String(t.side || (tIdx === 0 ? 'BLUE' : 'RED')).toUpperCase(),
          totalGold,
          goldAt15m,
          firstDragon: false,
          firstBaron: false,
          bans,
          dragons: obj.dragons,
          barons: obj.barons,
          towers: obj.towers,
          voidgrubs: obj.voidgrubs,
          players,
        };
      }) as [NormalizedTeamGame, NormalizedTeamGame];

      if (rawFirstDrag[0] !== null || rawFirstDrag[1] !== null) {
        parsedTeams[0].firstDragon = Boolean(rawFirstDrag[0]);
        parsedTeams[1].firstDragon = Boolean(rawFirstDrag[1]) && !parsedTeams[0].firstDragon;
      } else if (parsedTeams[0].dragons > 0 && parsedTeams[1].dragons === 0) {
        parsedTeams[0].firstDragon = true;
      } else if (parsedTeams[1].dragons > 0 && parsedTeams[0].dragons === 0) {
        parsedTeams[1].firstDragon = true;
      }

      if (rawFirstBaron[0] !== null || rawFirstBaron[1] !== null) {
        parsedTeams[0].firstBaron = Boolean(rawFirstBaron[0]);
        parsedTeams[1].firstBaron = Boolean(rawFirstBaron[1]) && !parsedTeams[0].firstBaron;
      } else if (parsedTeams[0].barons > 0 && parsedTeams[1].barons === 0) {
        parsedTeams[0].firstBaron = true;
      } else if (parsedTeams[1].barons > 0 && parsedTeams[0].barons === 0) {
        parsedTeams[1].firstBaron = true;
      }

      let winner = String(g.winner ?? '').trim();
      if (!winner) {
        if (rawWon[0] === true && rawWon[1] !== true) winner = parsedTeams[0].name;
        else if (rawWon[1] === true && rawWon[0] !== true) winner = parsedTeams[1].name;
        else winner = parsedTeams[0].totalGold >= parsedTeams[1].totalGold ? parsedTeams[0].name : parsedTeams[1].name;
      }

      const clockObj = isRecord(g.clock) ? g.clock : null;
      const rawDur = g.durationSec !== undefined && g.durationSec !== null ? g.durationSec : clockObj?.currentSeconds;
      const durationSec = safeInt(rawDur, 1900);

      normGames.push({
        id: String(g.id || `g${gIdx + 1}`),
        durationSec,
        finished: typeof g.finished === 'boolean' ? g.finished : true,
        winner,
        teams: parsedTeams,
      });
    });

    if (normGames.length) {
      normalized.push({
        id: String(s.id || `series-${idx + 1}`),
        tournament: String(s.tournament || 'Imported GRID Series'),
        format: String(s.format || 'Bo3'),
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
  return roundHalfUp(entropy, 2);
}

export function summarizeTeams(seriesList: readonly NormalizedSeries[]): TeamMacroReport[] {
  interface Bucket {
    games: number;
    wins: number;
    gd15Sum: number;
    gd15Games: number;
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
            gd15Games: 0,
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
        if (team.goldAt15m !== null && opp.goldAt15m !== null) {
          b.gd15Sum += team.goldAt15m - opp.goldAt15m;
          b.gd15Games += 1;
        }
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
    const avgGd15 = b.gd15Games ? roundHalfUp(b.gd15Sum / b.gd15Games, 1) : null;
    const avgGrubs = roundHalfUp(b.voidgrubs / g, 2);
    const avgDrags = roundHalfUp(b.dragons / g, 2);
    const winRatePct = roundHalfUp((b.wins / g) * 100, 1);
    const earlyWr = b.earlyGames ? roundHalfUp((b.earlyWins / b.earlyGames) * 100, 1) : 0;
    const lateWr = b.lateGames ? roundHalfUp((b.lateWins / b.lateGames) * 100, 1) : 0;

    let macroArchetype = 'Reactive Mid-Game Counterpunch';
    if (avgGrubs >= 3.5 && (avgGd15 === null || avgGd15 > 500)) macroArchetype = 'Early Voidgrub / Snowball Tempo';
    else if (avgDrags >= 2.5 && lateWr >= earlyWr) macroArchetype = 'Dragon-Soul Late Scaling';
    else if ((avgGd15 !== null && avgGd15 > 0) || (avgGd15 === null && winRatePct >= 50))
      macroArchetype = 'Balanced Skirmish Control';

    const sortDesc = (m: Map<string, number>): [string, number][] =>
      [...m.entries()]
        .sort((a, c) => (c[1] !== a[1] ? c[1] - a[1] : cmpCodepoint(a[0], c[0])))
        .slice(0, 5);

    reports.push({
      teamName,
      gamesPlayed: g,
      wins: b.wins,
      winRatePct,
      avgGoldDiff15m: avgGd15,
      firstDragonRatePct: roundHalfUp((b.firstDrag / g) * 100, 1),
      firstBaronRatePct: roundHalfUp((b.firstBaron / g) * 100, 1),
      avgDragons: avgDrags,
      avgVoidgrubs: avgGrubs,
      avgTowers: roundHalfUp(b.towers / g, 2),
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
    return cmpCodepoint(a.teamName, b.teamName);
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

  // Official GRID Live Data Feed Series State GraphQL schema (GameTeamStateLol / GamePlayerStateLol)
  const query = `query LoLSeriesState($seriesId: ID!) {
    seriesState(id: $seriesId) {
      id
      format
      games {
        id
        sequenceNumber
        finished
        clock { currentSeconds }
        draftActions {
          type
          drafter { id }
          draftable { name }
        }
        teams {
          id
          name
          side
          won
          netWorth
          money
          objectives { type completionCount completedFirst }
          players {
            name
            kills
            deaths
            killAssistsGiven
            netWorth
            character { name }
          }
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
