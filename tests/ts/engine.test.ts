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

test('1. TS Fearless Draft 20-step lifecycle, Game 2 lockouts & Markdown brief export', () => {
  let state = createInitialDraft({ seriesFormat: 'Bo5', blueTeam: 'Cloud9 Benchmark', redTeam: 'Apex Tempo' });
  for (let i = 0; i < PRO_DRAFT_SEQUENCE.length; i++) {
    const recs = recommendNext(state, 1);
    assert.ok(recs.length === 1);
    state = applyDraftAction(state, recs[0].championId);
  }
  assert.equal(state.bluePicks.length, 5);
  assert.equal(state.redPicks.length, 5);

  const game2 = advanceFearlessGame(state, true);
  assert.equal(game2.gameNumber, 2);
  assert.equal(game2.fearlessLocked.length, 10);
  assert.throws(() => applyDraftAction(game2, state.bluePicks[0]), /unavailable/);

  const brief = exportCoachBriefMarkdown(state, evaluateDraft(state.bluePicks, state.redPicks));
  assert.match(brief, /FearlessPulse Coach Prep Brief/);
  assert.match(brief, /Explainable Log-Odds Decomposition/);
});

test('2. Cross-language Python <-> TypeScript parity: win probability & recommendations match exactly', () => {
  const blue = ['Rumble', 'Vi', 'Ahri', 'Kaisa', 'Rell'];
  const red = ['Renekton', 'LeeSin', 'Orianna', 'Ezreal', 'Alistar'];
  const tsEval = evaluateDraft(blue, red);

  const pyEvalOut = execFileSync(
    pythonBin(),
    ['-m', 'fearless_pulse.cli', 'evaluate', '--blue', blue.join(','), '--red', red.join(',')],
    { encoding: 'utf8' },
  );
  const pyEval = JSON.parse(pyEvalOut);
  assert.equal(tsEval.blueWinProb, pyEval.blue_win_prob);
  assert.equal(tsEval.redWinProb, pyEval.red_win_prob);
  assert.equal(tsEval.totalLogit, pyEval.total_logit);
  assert.equal(tsEval.synergyDeltaLogit, pyEval.synergy_delta_logit);
  assert.equal(tsEval.counterDeltaLogit, pyEval.counter_delta_logit);
  assert.equal(tsEval.compBalanceDeltaLogit, pyEval.comp_balance_delta_logit);

  // Also verify Top-5 recommendation exact parity under Fearless lockouts
  let s = createInitialDraft({ fearlessLocked: ['Rumble', 'Vi', 'Ahri', 'Kaisa', 'Rell', 'Ornn', 'Sejuani', 'Azir', 'Xayah', 'Rakan'] });
  s = applyDraftAction(s, 'Skarner');
  s = applyDraftAction(s, 'Aurora');
  const tsRecs = recommendNext(s, 5);

  const pyRecOut = execFileSync(
    pythonBin(),
    [
      '-m',
      'fearless_pulse.cli',
      'recommend',
      '--locked',
      s.fearlessLocked.join(','),
      '--steps',
      'Skarner,Aurora',
      '--top-k',
      '5',
    ],
    { encoding: 'utf8' },
  );
  const pyRecs = JSON.parse(pyRecOut).recommendations;
  assert.deepEqual(
    tsRecs.map((r) => [r.championId, r.deltaWinProbPct]),
    pyRecs.map((r: any) => [r.champion_id, r.delta_win_prob_pct]),
  );
});

test('3. Cross-language Python <-> TypeScript parity: GRID macro scouting KPIs match exactly', () => {
  const tsReports = summarizeTeams(loadSampleGridSeries());
  const pyScoutOut = execFileSync(pythonBin(), ['-m', 'fearless_pulse.cli', 'scout'], { encoding: 'utf8' });
  const pyReports = JSON.parse(pyScoutOut);

  assert.equal(tsReports.length, pyReports.length);
  for (let i = 0; i < tsReports.length; i++) {
    assert.equal(tsReports[i].teamName, pyReports[i].team_name);
    assert.equal(tsReports[i].winRatePct, pyReports[i].win_rate_pct);
    assert.equal(tsReports[i].avgGoldDiff15m, pyReports[i].avg_gold_diff_15m);
    assert.equal(tsReports[i].championPoolEntropy, pyReports[i].champion_pool_entropy);
    assert.equal(tsReports[i].macroArchetype, pyReports[i].macro_archetype);
  }
});

test('4. fetchLiveGridSeriesState handles non-JSON HTTP 502 and GraphQL errors safely', async () => {
  assert.equal(CHAMPIONS.length, 40);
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
});
