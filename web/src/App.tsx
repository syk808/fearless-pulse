import React, { useMemo, useState } from 'react';
import {
  advanceFearlessGame,
  applyDraftAction,
  CHAMPION_MAP,
  CHAMPIONS,
  createInitialDraft,
  evaluateDraft,
  exportCoachBriefMarkdown,
  getNextTurn,
  getUnavailableIds,
  PRO_DRAFT_SEQUENCE,
  recommendNext,
  ROLES,
  rolePoolStatus,
  type DraftState,
  type Role,
  type SeriesFormat,
} from '../../src/draftEngine';
import {
  fetchLiveGridSeriesState,
  loadSampleGridSeries,
  parseGridSeriesPayload,
  summarizeTeams,
  type NormalizedSeries,
} from '../../src/gridScouting';

const champName = (id: string) => CHAMPION_MAP.get(id)?.name ?? id;

export function App() {
  const [seriesList, setSeriesList] = useState<NormalizedSeries[]>(() => loadSampleGridSeries());
  const [datasetSource, setDatasetSource] = useState<string>('Built-in Synthetic GRID Benchmark (3 Bo3 Scrims · 5 Games)');
  const [draft, setDraft] = useState<DraftState>(() =>
    createInitialDraft({ seriesFormat: 'Bo5', blueTeam: 'Cloud9 Benchmark', redTeam: 'Apex Tempo' }),
  );
  const [history, setHistory] = useState<DraftState[]>([]);
  const [roleFilter, setRoleFilter] = useState<'ALL' | Role>('ALL');
  const [search, setSearch] = useState('');
  const [draftError, setDraftError] = useState<string | null>(null);
  const [briefNotice, setBriefNotice] = useState<string | null>(null);

  // GRID JSON / optional live GraphQL import controls
  const [gridJsonInput, setGridJsonInput] = useState('');
  const [gridSeriesId, setGridSeriesId] = useState('');
  const [gridApiKey, setGridApiKey] = useState('');
  const [gridBusy, setGridBusy] = useState(false);
  const [gridMsg, setGridMsg] = useState<{ tone: 'ok' | 'err' | 'warn'; text: string } | null>(null);

  const macroReports = useMemo(() => summarizeTeams(seriesList), [seriesList]);
  const teamOptions = useMemo(() => {
    const names = new Set<string>(macroReports.map((r) => r.teamName));
    names.add(draft.blueTeam);
    names.add(draft.redTeam);
    return Array.from(names);
  }, [macroReports, draft.blueTeam, draft.redTeam]);

  const breakdown = useMemo(() => evaluateDraft(draft.bluePicks, draft.redPicks), [draft.bluePicks, draft.redPicks]);
  const recommendations = useMemo(() => recommendNext(draft, 5), [draft]);
  const poolStats = useMemo(() => rolePoolStatus(draft.fearlessLocked), [draft.fearlessLocked]);
  const unavailable = useMemo(() => getUnavailableIds(draft), [draft]);
  const nextTurn = getNextTurn(draft);

  const filteredChampions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return CHAMPIONS.filter((c) => {
      if (roleFilter !== 'ALL' && !c.roles.includes(roleFilter)) return false;
      if (q && !c.name.toLowerCase().includes(q) && !c.id.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [roleFilter, search]);

  function bindTeam(side: 'BLUE' | 'RED', teamName: string) {
    setDraft((prev) => (side === 'BLUE' ? { ...prev, blueTeam: teamName } : { ...prev, redTeam: teamName }));
  }

  function handleSwapTeams() {
    setDraft((prev) => ({ ...prev, blueTeam: prev.redTeam, redTeam: prev.blueTeam }));
  }

  function handleApplyChampion(championId: string) {
    setDraftError(null);
    setBriefNotice(null);
    try {
      const next = applyDraftAction(draft, championId);
      setHistory((prev) => [...prev, draft]);
      setDraft(next);
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : String(err));
    }
  }

  function handleAutoStep() {
    if (!recommendations.length) return;
    handleApplyChampion(recommendations[0].championId);
  }

  function handleAutoFinishGame() {
    setDraftError(null);
    setBriefNotice(null);
    let cur = draft;
    const trail = [...history];
    try {
      while (getNextTurn(cur) !== null) {
        const recs = recommendNext(cur, 1);
        if (!recs.length) break;
        trail.push(cur);
        cur = applyDraftAction(cur, recs[0].championId);
      }
      setHistory(trail);
      setDraft(cur);
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : String(err));
    }
  }

  function handleUndo() {
    if (!history.length) return;
    setDraftError(null);
    setDraft(history[history.length - 1]);
    setHistory((prev) => prev.slice(0, -1));
  }

  function handleAdvanceGame() {
    setDraftError(null);
    setBriefNotice(null);
    try {
      const nextGame = advanceFearlessGame(draft, true);
      setHistory((prev) => [...prev, draft]);
      setDraft(nextGame);
    } catch (err) {
      setDraftError(err instanceof Error ? err.message : String(err));
    }
  }

  function handleResetSeries(format: SeriesFormat = draft.seriesFormat) {
    setDraftError(null);
    setBriefNotice(null);
    setHistory([]);
    setDraft(createInitialDraft({ seriesFormat: format, blueTeam: draft.blueTeam, redTeam: draft.redTeam }));
  }

  function handleExportBrief() {
    const md = exportCoachBriefMarkdown(draft, breakdown);
    try {
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `FearlessPulse_Game${draft.gameNumber}_Brief.md`;
      a.click();
      URL.revokeObjectURL(url);
      setBriefNotice(`Exported Game ${draft.gameNumber} Coach Prep Brief (${md.length} chars) as Markdown.`);
    } catch {
      setBriefNotice(`Generated Game ${draft.gameNumber} Coach Prep Brief (${md.length} chars).`);
    }
  }

  function syncDraftTeamsToSeries(norm: NormalizedSeries[]) {
    const reports = summarizeTeams(norm);
    if (reports.length >= 2) {
      setDraft((prev) => ({ ...prev, blueTeam: reports[0].teamName, redTeam: reports[1].teamName }));
    } else if (reports.length === 1) {
      setDraft((prev) => ({ ...prev, blueTeam: reports[0].teamName }));
    }
  }

  function handleImportGridJson() {
    setGridMsg(null);
    const trimmed = gridJsonInput.trim();
    if (!trimmed) {
      setGridMsg({ tone: 'err', text: 'Paste a GRID Series State JSON object or array first.' });
      return;
    }
    try {
      const parsed = JSON.parse(trimmed);
      const norm = parseGridSeriesPayload(parsed);
      setSeriesList(norm);
      syncDraftTeamsToSeries(norm);
      const totalGames = norm.reduce((acc, s) => acc + s.games.length, 0);
      setDatasetSource(`Imported Custom GRID JSON (${norm.length} series · ${totalGames} games)`);
      setGridMsg({
        tone: 'ok',
        text: `Parsed ${norm.length} GRID series (${totalGames} games), refreshed KPIs, and bound top teams to the draft board.`,
      });
    } catch (err) {
      setGridMsg({ tone: 'err', text: err instanceof Error ? err.message : 'Invalid GRID JSON payload.' });
    }
  }

  async function handleLiveGridQuery() {
    setGridMsg(null);
    setGridBusy(true);
    try {
      const res = await fetchLiveGridSeriesState({ seriesId: gridSeriesId, apiKey: gridApiKey });
      if (res.ok && res.series) {
        setSeriesList(res.series);
        syncDraftTeamsToSeries(res.series);
        const totalGames = res.series.reduce((acc, s) => acc + s.games.length, 0);
        setDatasetSource(`Live GRID Series ${gridSeriesId.trim()} (${totalGames} games)`);
        setGridMsg({ tone: 'ok', text: `Loaded live GRID Series ${gridSeriesId.trim()} (${totalGames} games).` });
      } else {
        setGridMsg({ tone: 'warn', text: res.error ?? 'Unable to query GRID API.' });
      }
    } finally {
      setGridBusy(false);
    }
  }

  const maxGames = draft.seriesFormat === 'Bo3' ? 3 : 5;
  const bluePct = (breakdown.blueWinProb * 100).toFixed(1);
  const redPct = (breakdown.redWinProb * 100).toFixed(1);

  return (
    <div className="page">
      <header className="header">
        <div className="brand">
          <h1>
            <span className="brand-dot" />
            FearlessPulse
          </h1>
          <p className="subtitle">
            Pro League of Legends Fearless Draft Simulator, Explainable Bayesian Win-Probability &amp; GRID Macro Scouting Desk
          </p>
        </div>
        <div className="pill-row">
          <span className="pill blue">Cloud9 × JetBrains · Category 2</span>
          <span className="pill violet">JetBrains Qodana CI</span>
          <span className="pill green">Python ↔ TS Parity Engine</span>
          <span className="pill amber">75-Champ Bo5 Fearless · GRID Schema</span>
        </div>
      </header>

      <section className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-label">Series &amp; Turn State</div>
          <div className="kpi-value" style={{ color: '#0369a1' }}>
            {draft.seriesFormat} · Game {draft.gameNumber}/{maxGames}
          </div>
          <div className="kpi-sub">
            {nextTurn
              ? `Step ${draft.stepIndex + 1}/20: ${nextTurn.side} ${nextTurn.action}`
              : draft.gameNumber < maxGames
                ? 'Draft Complete (20/20) — Ready to Lock Fearless Game'
                : `Final Game ${maxGames}/${maxGames} Complete`}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Fearless Pool Lockout</div>
          <div className="kpi-value" style={{ color: '#92400e' }}>
            {draft.fearlessLocked.length} / {CHAMPIONS.length} Locked
          </div>
          <div className="kpi-sub">
            {CHAMPIONS.length - unavailable.size} champions currently draftable this game
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Flex Concealment</div>
          <div className="kpi-value" style={{ color: '#6d28d9' }}>
            B: {breakdown.blueFlexPicks.length} · R: {breakdown.redFlexPicks.length}
          </div>
          <div className="kpi-sub">
            {breakdown.blueFlexPicks.length || breakdown.redFlexPicks.length
              ? `Active flex: ${[...breakdown.blueFlexPicks, ...breakdown.redFlexPicks].slice(0, 3).join(', ')}`
              : 'Lock multi-role champions in Pick Phase 1 to hide lanes'}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-label">Scouted GRID Sample</div>
          <div className="kpi-value" style={{ color: '#047857' }}>
            {macroReports.length} Teams
          </div>
          <div className="kpi-sub">{datasetSource}</div>
        </div>
      </section>

      <section className="winbar-wrap" aria-label="Explainable Win Probability Bar">
        <div className="winbar-head">
          <span style={{ color: '#0369a1' }}>
            BLUE · {draft.blueTeam}: {bluePct}%
          </span>
          <span style={{ fontSize: 12, color: '#475569', fontFamily: 'var(--mono)' }}>
            Logit {breakdown.totalLogit >= 0 ? '+' : ''}
            {breakdown.totalLogit.toFixed(4)}
          </span>
          <span style={{ color: '#b91c1c' }}>
            {redPct}% · {draft.redTeam} · RED
          </span>
        </div>
        <div className="winbar-track">
          <div className="winbar-blue" style={{ width: `${bluePct}%` }} />
          <div className="winbar-red" />
        </div>
        <div className="decomp-row">
          <span>Side Prior: {breakdown.sidePriorLogit >= 0 ? '+' : ''}{breakdown.sidePriorLogit.toFixed(2)}</span>
          <span>Meta Base: {breakdown.baseDeltaLogit >= 0 ? '+' : ''}{breakdown.baseDeltaLogit.toFixed(2)}</span>
          <span>Synergy: {breakdown.synergyDeltaLogit >= 0 ? '+' : ''}{breakdown.synergyDeltaLogit.toFixed(2)}</span>
          <span>Counters: {breakdown.counterDeltaLogit >= 0 ? '+' : ''}{breakdown.counterDeltaLogit.toFixed(2)}</span>
          <span>Comp Balance: {breakdown.compBalanceDeltaLogit >= 0 ? '+' : ''}{breakdown.compBalanceDeltaLogit.toFixed(2)}</span>
        </div>
      </section>

      <main className="grid-2">
        <section id="draft-board" className="card">
          <div className="card-head">
            <h2>1. Official 20-Step Fearless Draft Board</h2>
            <div className="toolbar" style={{ marginBottom: 0 }}>
              <button
                type="button"
                className={draft.seriesFormat === 'Bo3' ? 'active-tab' : ''}
                onClick={() => handleResetSeries('Bo3')}
              >
                Bo3
              </button>
              <button
                type="button"
                className={draft.seriesFormat === 'Bo5' ? 'active-tab' : ''}
                onClick={() => handleResetSeries('Bo5')}
              >
                Bo5
              </button>
              <button type="button" onClick={handleUndo} disabled={!history.length}>
                Undo
              </button>
              <button type="button" onClick={() => handleResetSeries(draft.seriesFormat)}>
                Reset
              </button>
            </div>
          </div>

          <div className="team-select-row">
            <label className="team-select-label blue">
              Blue Side Team
              <select
                id="blue-team-select"
                aria-label="Blue Side Team"
                value={draft.blueTeam}
                onChange={(e) => bindTeam('BLUE', e.target.value)}
              >
                {teamOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <button id="btn-swap-teams" type="button" onClick={handleSwapTeams} style={{ marginTop: 15 }}>
              ⇄ Swap
            </button>
            <label className="team-select-label red">
              Red Side Team
              <select
                id="red-team-select"
                aria-label="Red Side Team"
                value={draft.redTeam}
                onChange={(e) => bindTeam('RED', e.target.value)}
              >
                {teamOptions.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="draft-sides">
            <div className="side-box blue">
              <div className="side-title">
                <span>BLUE · {draft.blueTeam}</span>
                <span>{draft.bluePicks.length}/5 Picks</span>
              </div>
              <div style={{ fontSize: 11.5, color: '#475569' }}>Bans ({draft.blueBans.length}/5):</div>
              <div className="slot-list">
                {draft.blueBans.length ? (
                  draft.blueBans.map((id) => (
                    <span key={id} className="slot-chip ban">
                      {champName(id)}
                    </span>
                  ))
                ) : (
                  <span className="muted-empty">—</span>
                )}
              </div>
              <div style={{ fontSize: 11.5, color: '#0369a1', marginTop: 8, fontWeight: 600 }}>Picks:</div>
              <div className="slot-list">
                {draft.bluePicks.length ? (
                  draft.bluePicks.map((id) => (
                    <span key={id} className="slot-chip pick-blue">
                      {champName(id)}
                    </span>
                  ))
                ) : (
                  <span className="muted-empty">Waiting for picks…</span>
                )}
              </div>
            </div>

            <div className="side-box red">
              <div className="side-title">
                <span>RED · {draft.redTeam}</span>
                <span>{draft.redPicks.length}/5 Picks</span>
              </div>
              <div style={{ fontSize: 11.5, color: '#475569' }}>Bans ({draft.redBans.length}/5):</div>
              <div className="slot-list">
                {draft.redBans.length ? (
                  draft.redBans.map((id) => (
                    <span key={id} className="slot-chip ban">
                      {champName(id)}
                    </span>
                  ))
                ) : (
                  <span className="muted-empty">—</span>
                )}
              </div>
              <div style={{ fontSize: 11.5, color: '#b91c1c', marginTop: 8, fontWeight: 600 }}>Picks:</div>
              <div className="slot-list">
                {draft.redPicks.length ? (
                  draft.redPicks.map((id) => (
                    <span key={id} className="slot-chip pick-red">
                      {champName(id)}
                    </span>
                  ))
                ) : (
                  <span className="muted-empty">Waiting for picks…</span>
                )}
              </div>
            </div>
          </div>

          <div className="toolbar">
            <button id="btn-auto-step" type="button" className="primary" onClick={handleAutoStep} disabled={!nextTurn}>
              Apply Top-EV {nextTurn ? `${nextTurn.side} ${nextTurn.action}` : 'Done'}
            </button>
            <button
              id="btn-auto-finish"
              type="button"
              className="violet-btn"
              onClick={handleAutoFinishGame}
              disabled={!nextTurn}
            >
              Auto-Complete Game {draft.gameNumber}
            </button>
            <button
              id="btn-advance-fearless"
              type="button"
              onClick={handleAdvanceGame}
              disabled={nextTurn !== null || draft.gameNumber >= maxGames}
            >
              Lock &amp; Start Fearless Game {Math.min(draft.gameNumber + 1, maxGames)}
            </button>
            <button id="btn-export-brief" type="button" onClick={handleExportBrief}>
              Export Coach Brief (.md)
            </button>
          </div>

          {draftError && (
            <div className="banner err" role="alert">
              {draftError}
            </div>
          )}
          {briefNotice && (
            <div className="banner ok" role="status" aria-live="polite">
              {briefNotice}
            </div>
          )}

          <div className="toolbar" style={{ marginTop: 10 }}>
            <input
              aria-label="Filter champions"
              placeholder="Search champion…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ flex: 1, minWidth: 150 }}
            />
            {(['ALL', ...ROLES] as const).map((r) => (
              <button
                key={r}
                type="button"
                className={roleFilter === r ? 'active-tab' : ''}
                onClick={() => setRoleFilter(r)}
              >
                {r}
              </button>
            ))}
          </div>

          <div className="champ-grid">
            {filteredChampions.map((c) => {
              const isLocked = draft.fearlessLocked.includes(c.id);
              const isUsed = !isLocked && unavailable.has(c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  disabled={isLocked || isUsed || !nextTurn}
                  className={`champ-btn ${isLocked ? 'disabled-locked' : isUsed ? 'disabled-used' : ''}`}
                  onClick={() => handleApplyChampion(c.id)}
                >
                  <strong>{c.name}</strong>
                  <span>
                    {c.roles.join('/')} · {c.damage} {isLocked ? '· LOCKED' : isUsed ? '· USED' : ''}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        <section id="ev-advisor" className="card">
          <div className="card-head">
            <h2>2. Next-Turn EV Advisor &amp; Fearless Scarcity</h2>
            <span className={`pill ${nextTurn?.side === 'RED' ? 'red' : 'blue'}`}>
              {nextTurn
                ? `${nextTurn.side} ${nextTurn.action} (${draft.stepIndex + 1}/${PRO_DRAFT_SEQUENCE.length})`
                : 'Game Locked'}
            </span>
          </div>

          {nextTurn === null ? (
            draft.gameNumber < maxGames ? (
              <div className="banner ok" role="status">
                All 20 steps complete! Click{' '}
                <strong>Lock &amp; Start Fearless Game {draft.gameNumber + 1}</strong> to carry all 10 picked champions
                into the Fearless lockout pool and swap sides.
              </div>
            ) : (
              <div className="banner ok" role="status">
                Final Game {maxGames}/{maxGames} complete! Export your Markdown <strong>Coach Brief (.md)</strong> or
                click <strong>Reset</strong> to start a new {draft.seriesFormat} series.
              </div>
            )
          ) : recommendations.length ? (
            <div className="rec-list">
              {recommendations.map((rec, idx) => {
                const isNeg = rec.deltaWinProbPct < 0;
                const sign = rec.deltaWinProbPct >= 0 ? '+' : '';
                const evLabel =
                  rec.action === 'PICK'
                    ? `${sign}${rec.deltaWinProbPct.toFixed(2)}%`
                    : `Deny ${sign}${rec.deltaWinProbPct.toFixed(2)}%`;
                return (
                  <div key={rec.championId} className="rec-item">
                    <div>
                      <strong>
                        #{idx + 1} {rec.championName}{' '}
                        <span style={{ fontWeight: 500, color: '#475569', fontSize: 12 }}>
                          ({rec.roles.join('/')})
                        </span>
                      </strong>
                      <div className="rec-meta">{rec.rationale}</div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span className={`rec-ev ${isNeg ? 'neg' : ''}`}>{evLabel}</span>
                      <button type="button" onClick={() => handleApplyChampion(rec.championId)}>
                        {rec.action}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="banner warn" role="alert">
              No eligible champions remain for this step. Reset or undo to continue.
            </div>
          )}

          <div style={{ marginTop: 14 }}>
            <strong style={{ fontSize: 13 }}>
              Fearless Role Pool Depletion ({draft.fearlessLocked.length} locked across series)
            </strong>
            <div className="role-bars">
              {ROLES.map((r) => {
                const st = poolStats[r];
                const isLow = st.remaining <= 5;
                return (
                  <div key={r} className={`role-pill ${isLow ? 'low' : ''}`}>
                    <div style={{ fontWeight: 700 }}>{r}</div>
                    <div style={{ fontFamily: 'var(--mono)', fontSize: 12.5 }}>
                      {st.remaining}/{st.total}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div style={{ marginTop: 14, fontSize: 12.5 }}>
            <div>
              <strong>Synergies:</strong>{' '}
              {[...breakdown.blueSynergies.map((s) => `B: ${s}`), ...breakdown.redSynergies.map((s) => `R: ${s}`)].join(
                ' | ',
              ) || 'None active yet'}
            </div>
            <div style={{ marginTop: 4 }}>
              <strong>Counters:</strong>{' '}
              {[...breakdown.blueCounters.map((s) => `B: ${s}`), ...breakdown.redCounters.map((s) => `R: ${s}`)].join(
                ' | ',
              ) || 'None active yet'}
            </div>
            {(breakdown.blueCompWarnings.length > 0 || breakdown.redCompWarnings.length > 0) && (
              <div className="banner warn" role="status">
                <strong>Composition Alerts:</strong>{' '}
                {[
                  ...breakdown.blueCompWarnings.map((w) => `Blue — ${w}`),
                  ...breakdown.redCompWarnings.map((w) => `Red — ${w}`),
                ].join(' · ')}
              </div>
            )}
          </div>
        </section>
      </main>

      <section id="grid-scouting" className="card" style={{ marginBottom: 16 }}>
        <div className="card-head">
          <h2>3. Automated GRID Macro Scouting &amp; Target-Ban Intelligence</h2>
          <span className="pill green">GRID Series State Schema Compatible</span>
        </div>

        <div style={{ overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Team &amp; Bind</th>
                <th>Record</th>
                <th>Avg GD@15</th>
                <th>1st Drag / Baron</th>
                <th>Grubs / Drags</th>
                <th>Pool Entropy</th>
                <th>Macro Archetype</th>
                <th>Top Picks &amp; Target Bans</th>
              </tr>
            </thead>
            <tbody>
              {macroReports.map((t) => (
                <tr key={t.teamName}>
                  <td>
                    <div>
                      <strong>{t.teamName}</strong>
                    </div>
                    <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => bindTeam('BLUE', t.teamName)}
                        aria-label={`Set ${t.teamName} as Blue side`}
                      >
                        → Blue
                      </button>
                      <button
                        type="button"
                        className="mini-btn"
                        onClick={() => bindTeam('RED', t.teamName)}
                        aria-label={`Set ${t.teamName} as Red side`}
                      >
                        → Red
                      </button>
                    </div>
                  </td>
                  <td style={{ fontFamily: 'var(--mono)' }}>
                    {t.wins}-{t.gamesPlayed - t.wins} ({t.winRatePct}%)
                  </td>
                  <td
                    style={{
                      fontFamily: 'var(--mono)',
                      color:
                        t.avgGoldDiff15m === null
                          ? '#475569'
                          : t.avgGoldDiff15m >= 0
                            ? '#047857'
                            : '#b91c1c',
                    }}
                  >
                    {t.avgGoldDiff15m === null
                      ? 'N/A'
                      : `${t.avgGoldDiff15m >= 0 ? '+' : ''}${t.avgGoldDiff15m}g`}
                  </td>
                  <td style={{ fontFamily: 'var(--mono)' }}>
                    {t.firstDragonRatePct}% / {t.firstBaronRatePct}%
                  </td>
                  <td style={{ fontFamily: 'var(--mono)' }}>
                    {t.avgVoidgrubs} / {t.avgDragons}
                  </td>
                  <td style={{ fontFamily: 'var(--mono)' }}>{t.championPoolEntropy} bits</td>
                  <td>{t.macroArchetype}</td>
                  <td>
                    <div>
                      <strong>Picks:</strong> {t.topPriorityPicks.slice(0, 3).map(([c, n]) => `${c}(${n})`).join(', ')}
                    </div>
                    <div style={{ color: '#475569' }}>
                      <strong>Banned vs:</strong>{' '}
                      {t.mostBannedAgainst.slice(0, 3).map(([c, n]) => `${c}(${n})`).join(', ') || '—'}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="grid-2" style={{ marginTop: 14, marginBottom: 0 }}>
          <div>
            <strong style={{ fontSize: 13 }}>
              Import Custom GRID Series State JSON (File Download / GraphQL Export)
            </strong>
            <textarea
              aria-label="Paste GRID Series State JSON"
              placeholder='Paste GRID JSON (e.g. {"series":[...]} or {"data":{"seriesState":{...}}})'
              value={gridJsonInput}
              onChange={(e) => setGridJsonInput(e.target.value)}
              style={{ marginTop: 6 }}
            />
            <div className="toolbar" style={{ marginTop: 6, marginBottom: 0 }}>
              <button id="btn-import-grid" type="button" className="primary" onClick={handleImportGridJson}>
                Parse &amp; Scout Custom GRID JSON
              </button>
              <button
                type="button"
                onClick={() => {
                  const sample = loadSampleGridSeries();
                  setSeriesList(sample);
                  syncDraftTeamsToSeries(sample);
                  setDatasetSource('Built-in Synthetic GRID Benchmark (3 Bo3 Scrims · 5 Games)');
                  setGridMsg({ tone: 'ok', text: 'Restored built-in synthetic benchmark dataset.' });
                }}
              >
                Restore Benchmark Sample
              </button>
            </div>
          </div>

          <div>
            <strong style={{ fontSize: 13 }}>Optional Live GRID Open Access GraphQL Query (Memory-Only Key)</strong>
            <div className="input-row" style={{ marginTop: 6 }}>
              <input
                aria-label="GRID Series ID"
                placeholder="GRID Series ID (e.g. 2629390)"
                value={gridSeriesId}
                onChange={(e) => setGridSeriesId(e.target.value)}
                style={{ flex: 1 }}
              />
              <input
                aria-label="Optional GRID API Key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                placeholder="GRID x-api-key (never stored)"
                value={gridApiKey}
                onChange={(e) => setGridApiKey(e.target.value)}
                style={{ flex: 1 }}
              />
            </div>
            <button type="button" onClick={handleLiveGridQuery} disabled={gridBusy}>
              {gridBusy ? 'Querying GRID GraphQL…' : 'Fetch Live GRID Series State'}
            </button>
          </div>
        </div>

        {gridMsg && (
          <div
            className={`banner ${gridMsg.tone}`}
            role={gridMsg.tone === 'err' ? 'alert' : 'status'}
            aria-live="polite"
            style={{ marginTop: 12 }}
          >
            {gridMsg.text}
          </div>
        )}
      </section>

      <section id="methodology-scope" className="card">
        <div className="card-head">
          <h2>4. Methodology, Honest Data Scope &amp; JetBrains Tooling</h2>
          <span className="pill violet">Python + TypeScript Parity · MIT License</span>
        </div>
        <div style={{ fontSize: 13, color: '#334155', display: 'grid', gap: 6 }}>
          <div>
            <strong>Explainable Quantitative Model:</strong> Win probability is computed transparently via sigmoid
            log-odds across 5 explicit components (Side Prior, Meta Base, Duo Synergy, Counter Matchups, and Composition
            Balance), mirrored identically between the Python 3.12 CLI package (<code>fearless_pulse/</code>) and browser
            engine (<code>src/draftEngine.ts</code>) with exact augmenting-path flex role matching across 75 pro-meta
            champions.
          </div>
          <div>
            <strong>Honest Data &amp; Riot IP Scope:</strong> Default scouting tables use a clearly labeled{' '}
            <em>Synthetic Benchmark Scrim Dataset</em> structured in official GRID Series State schema; coaches can
            import genuine GRID GraphQL/JSON exports (supporting official <code>objectives</code> arrays,{' '}
            <code>draftActions</code>, <code>won</code>, and <code>netWorth</code>) or query GRID Open Access directly
            with a memory-only API key. FearlessPulse is an independent open-source analytics tool with zero copyrighted
            Riot Games artwork or logos.
          </div>
          <div>
            <strong>JetBrains Tooling:</strong> The Python quantitative core is analyzed in GitHub Actions CI by
            JetBrains&apos; official open-source <code>jetbrains/qodana-python-community:2024.3</code> linter (
            <code>qodana.yaml</code>, 0-problem gate) and structured natively for JetBrains PyCharm / WebStorm workflows.
          </div>
        </div>
      </section>
    </div>
  );
}
