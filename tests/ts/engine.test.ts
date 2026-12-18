import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import {
  advanceFearlessGame,
  applyDraftAction,
  CHAMPIONS,
  createInitialDraft,
  evaluateDraft,
  exportCoachBriefMarkdown,
  PRO_DRAFT_SEQUENCE,
  recommendNext,
} from '../../src/draftEngine.js';
import {
  fetchLiveGridSeriesState,
  loadSampleGridSeries,
  parseGridSeriesPayload,
  summarizeTeams,
} from '../../src/gridScouting.js';

function pythonBin(): string {
  return process.platform === 'win32' ? 'C:\\Python312\\python.exe' : 'python3';
}

test('1. Full 5-game Bo5 Fearless Draft (100 steps, 50 unique picks) & Markdown brief export', () => {
  assert.equal(CHAMPIONS.length, 75);
  let state = createInitialDraft({ seriesFormat: 'Bo5', blueTeam: 'Cloud9 Benchmark', redTeam: 'Apex Tempo' });
  const allPicked = new Set<string>();

  for (let gameNum = 1; gameNum <= 5; gameNum++) {
    assert.equal(state.gameNumber, gameNum);
    assert.equal(state.fearlessLocked.length, (gameNum - 1) * 10);
    for (let i = 0; i < PRO_DRAFT_SEQUENCE.length; i++) {
      const recs = recommendNext(state, 1);
      assert.equal(recs.length, 1, `Stalled at Game ${gameNum} step ${i}`);
      state = applyDraftAction(state, recs[0].championId);
    }
    assert.equal(state.bluePicks.length, 5);
    assert.equal(state.redPicks.length, 5);
    for (const p of [...state.bluePicks, ...state.redPicks]) {
      assert.equal(allPicked.has(p), false, `Repeated Fearless pick ${p} in Game ${gameNum}`);
      allPicked.add(p);
    }
    if (gameNum < 5) {
      const nextGame = advanceFearlessGame(state, true);
      assert.equal(nextGame.blueTeam, state.redTeam);
      assert.throws(() => applyDraftAction(nextGame, state.bluePicks[0]), /unavailable/);
      state = nextGame;
    }
  }
  assert.equal(allPicked.size, 50);
  const brief = exportCoachBriefMarkdown(state, evaluateDraft(state.bluePicks, state.redPicks));
  assert.match(brief, /FearlessPulse Coach Prep Brief — Bo5 Game 5/);
  assert.match(brief, /Explainable Log-Odds Decomposition/);
});

test('2. Bipartite flex reassignment allows pure TOP picks after Rumble B1', () => {
  let s = createInitialDraft();
  for (const b of ['Azir', 'Orianna', 'Ahri', 'Syndra', 'Sylas', 'Taliyah']) s = applyDraftAction(s, b);
  s = applyDraftAction(s, 'Rumble'); // Blue B1 (TOP/MID)
  s = applyDraftAction(s, 'Vi');
  s = applyDraftAction(s, 'Kaisa');
  const ids = new Set(recommendNext(s, 75).map((r) => r.championId));
  assert.ok(ids.has('KSante'));
  assert.ok(ids.has('Ornn'));
  assert.ok(ids.has('Ambessa'));
});

test('3. Cross-language Python <-> TypeScript exact parity across evaluate, full-game top-10 recommend & tie-breaks', () => {
  const blue = ['Rumble', 'Vi', 'Ahri', 'Kaisa', 'Rell'];
  const red = ['Renekton', 'LeeSin', 'Orianna', 'Ezreal', 'Alistar'];
  const tsEval = evaluateDraft(blue, red);
  assert.equal(Number((tsEval.blueWinProb + tsEval.redWinProb).toFixed(4)), 1);

  const pyEval = JSON.parse(
    execFileSync(pythonBin(), ['-m', 'fearless_pulse.cli', 'evaluate', '--blue', blue.join(','), '--red', red.join(',')], {
      encoding: 'utf8',
    }),
  );
  assert.equal(tsEval.blueWinProb, pyEval.blue_win_prob);
  assert.equal(tsEval.redWinProb, pyEval.red_win_prob);
  assert.equal(tsEval.totalLogit, pyEval.total_logit);
  assert.equal(tsEval.synergyDeltaLogit, pyEval.synergy_delta_logit);
  assert.equal(tsEval.counterDeltaLogit, pyEval.counter_delta_logit);
  assert.equal(tsEval.compBalanceDeltaLogit, pyEval.comp_balance_delta_logit);

  // Duplicate picks throw cleanly
  assert.throws(() => evaluateDraft(['Vi', 'Vi'], ['Ornn']), /Duplicate champion/);
  assert.throws(() => evaluateDraft(['Vi'], ['Vi']), /Duplicate champion/);

  // Full 20-step top-10 recommendation parity (including codepoint tie-breaking & BAN formatting)
  let s = createInitialDraft();
  const steps: string[] = [];
  for (let i = 0; i < PRO_DRAFT_SEQUENCE.length; i++) {
    const tsRecs = recommendNext(s, 10);
    const pyOut = JSON.parse(
      execFileSync(
        pythonBin(),
        ['-m', 'fearless_pulse.cli', 'recommend', '--steps', steps.join(','), '--top-k', '10'],
        { encoding: 'utf8' },
      ),
    );
    assert.deepEqual(
      tsRecs.map((r) => [r.championId, r.deltaWinProbPct, r.rationale]),
      pyOut.recommendations.map((r: any) => [r.champion_id, r.delta_win_prob_pct, r.rationale]),
      `Parity mismatch at step ${i}`,
    );
    for (const r of tsRecs) assert.ok(!r.rationale.includes('+-'), `Malformed sign in ${r.rationale}`);
    steps.push(tsRecs[0].championId);
    s = applyDraftAction(s, tsRecs[0].championId);
  }
});

test('4. Cross-language Python <-> TypeScript parity: GRID scouting KPIs & codepoint tie-breaks', () => {
  const tsReports = summarizeTeams(loadSampleGridSeries());
  const pyReports = JSON.parse(execFileSync(pythonBin(), ['-m', 'fearless_pulse.cli', 'scout'], { encoding: 'utf8' }));
  assert.equal(tsReports.length, pyReports.length);
  for (let i = 0; i < tsReports.length; i++) {
    assert.equal(tsReports[i].teamName, pyReports[i].team_name);
    assert.equal(tsReports[i].winRatePct, pyReports[i].win_rate_pct);
    assert.equal(tsReports[i].avgGoldDiff15m, pyReports[i].avg_gold_diff_15m);
    assert.equal(tsReports[i].championPoolEntropy, pyReports[i].champion_pool_entropy);
    assert.equal(tsReports[i].macroArchetype, pyReports[i].macro_archetype);
    assert.deepEqual(tsReports[i].topPriorityPicks, pyReports[i].top_priority_picks);
    assert.deepEqual(tsReports[i].mostBannedAgainst, pyReports[i].most_banned_against);
  }

  // Verify KSante sorts before Kaisa (ASCII codepoint order matching Python)
  const tiePayload = {
    games: [
      {
        winner: 'T1',
        teams: [
          { name: 'T1', players: [{ championId: 'Kaisa' }, { championId: 'KSante' }, { championId: 'Kalista' }] },
          { name: 'T2', players: [{ championId: 'Vi' }] },
        ],
      },
    ],
  };
  const tieRep = summarizeTeams(parseGridSeriesPayload(tiePayload));
  assert.deepEqual(
    tieRep[0].topPriorityPicks.map(([c]) => c),
    ['KSante', 'Kaisa', 'Kalista'],
  );
});

test('5. Official GRID GraphQL array schema, null safety, firstDragon non-double-count & HTTP error handling', async () => {
  const officialGql = {
    data: {
      seriesState: {
        id: '2629390',
        format: 'Bo3',
        games: [
          null,
          {
            id: 'g1',
            finished: true,
            clock: { currentSeconds: 1850 },
            draftActions: [
              { type: 'ban', drafter: { id: 't1' }, draftable: { name: 'Azir' } },
              { type: 'ban', drafter: { id: 't2' }, draftable: { name: 'Rumble' } },
            ],
            teams: [
              {
                id: 't1',
                name: 'Cloud9 Live',
                side: 'BLUE',
                won: true,
                netWorth: 62000,
                objectives: [
                  { type: 'slayDragon', completionCount: 3, completedFirst: true },
                  { type: 'slayBaron', completionCount: 1, completedFirst: true },
                  { type: 'slayVoidgrub', completionCount: 5 },
                ],
                players: [{ name: 'P1', kills: 5, deaths: 1, killAssistsGiven: 9, character: { name: 'Ahri' } }],
              },
              {
                id: 't2',
                name: 'Rival Live',
                side: 'RED',
                won: false,
                netWorth: 51000,
                objectives: [{ type: 'slayDragon', completionCount: 2, completedFirst: false }],
                players: [{ name: 'P2', kills: 'bad', character: null }],
              },
            ],
          },
        ],
      },
    },
  };

  const okRes = await fetchLiveGridSeriesState({
    seriesId: '2629390',
    apiKey: 'demo-key',
    fetchImpl: (async () => new Response(JSON.stringify(officialGql), { status: 200 })) as any,
  });
  assert.equal(okRes.ok, true);
  const reports = summarizeTeams(okRes.series!);
  const c9 = reports.find((r) => r.teamName === 'Cloud9 Live')!;
  const rival = reports.find((r) => r.teamName === 'Rival Live')!;
  assert.equal(c9.wins, 1);
  assert.equal(c9.avgGoldDiff15m, null);
  assert.equal(c9.firstDragonRatePct, 100);
  assert.equal(rival.firstDragonRatePct, 0);
  assert.deepEqual(c9.mostBannedAgainst, [['Rumble', 1]]);

  const res502 = await fetchLiveGridSeriesState({
    seriesId: '12345',
    apiKey: 'test-key',
    fetchImpl: (async () => new Response('<html>502 Bad Gateway</html>', { status: 502 })) as any,
  });
  assert.equal(res502.ok, false);
  assert.match(res502.error ?? '', /HTTP 502/);

  const resGqlErr = await fetchLiveGridSeriesState({
    seriesId: '12345',
    apiKey: 'test-key',
    fetchImpl: (async () =>
      new Response(JSON.stringify({ errors: [{ message: 'Series not found' }] }), { status: 200 })) as any,
  });
  assert.equal(resGqlErr.ok, false);
  assert.match(resGqlErr.error ?? '', /Series not found/);

  assert.throws(() => parseGridSeriesPayload({ bad: true }), /Unrecognized GRID/);
  assert.throws(() => parseGridSeriesPayload({ games: [{ teams: [null, null] }] }), /no games with 2 valid teams/);
});
