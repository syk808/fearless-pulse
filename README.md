# FearlessPulse — Pro LoL Fearless Draft Simulator, Win-Probability & GRID Macro Scouting Desk

**Built for the Cloud9 × JetBrains: Sky's The Limit Hackathon 2026 (Category 2: League of Legends Macro Scouting & Draft Management System).**

FearlessPulse replaces ad-hoc coaching spreadsheets with a deterministic **full 5-game Bo3 / Bo5 Fearless Draft simulator**, an **explainable 5-component log-odds win-probability & next-turn EV advisor**, and an **automated GRID Series State macro scouting analyzer** — powered by a dual-runtime **Python 3.12 + TypeScript** engine verified by cross-language parity tests and **JetBrains Qodana** CI (0-problem quality gate).

- **Live Web Coaching Studio**: https://syk808.github.io/fearless-pulse/
- **Open-Source License**: MIT (`LICENSE`)
- **JetBrains Tooling**: Official JetBrains Qodana (`jetbrains/qodana-python-community:2026.3` via `qodana.yaml` + `JetBrains/qodana-action@v2026.3.4` 0-problem gate in CI) + native PyCharm / WebStorm project layout.

---

## Key Capabilities for Pro LoL Coaching Staff

1. **Official 20-Step Bo3 / Bo5 Fearless Draft Board (Full 5-Game 100-Step Pool)**
   - Enforces the exact tournament sequence (`Ban1 × 6 → Pick1 × 6 → Ban2 × 4 → Pick2 × 4`) across a **75-champion pro-meta pool** (15 primary champions per lane plus multi-role flexes), supporting complete 5-game Bo5 Fearless series (40 locked picks + 20 Game 5 actions without pool exhaustion).
   - Uses **exact bipartite augmenting-path role matching** so multi-role flex picks (e.g. B1 `Rumble` TOP/MID or `Poppy` JGL/SUP/TOP) freely reassign lanes as subsequent picks lock in.
   - Binds any scouted GRID team directly into **Blue / Red Side** selectors (with one-click side swap) and exports a formatted Markdown **Coach Prep Brief** (`Export Coach Brief (.md)`).

2. **Explainable 5-Component Bayesian Log-Odds Win-Probability & EV Advisor**
   - Computes $P(\text{Blue Win}) = \sigma(\beta_{\text{side}} + \Delta_{\text{base}} + \Delta_{\text{synergy}} + \Delta_{\text{counter}} + \Delta_{\text{balance}})$ across **75 pro-meta champions, 30 duo synergies, and 30 matchup/teamfight counters**, plus Phase-1 flex concealment, duplicate-role detection, damage-profile diversity, and engage/frontline floors.
   - Ranks the **Top-5 Next Picks** (maximizing side Δ Win%) or **Top-5 Target Bans** (denying the opponent's highest-EV open picks) strictly under active Fearless lockouts.

3. **Official GRID Series State Schema Importer & Automated Macro Scouting**
   - Parses both official **GRID Live Data Feed Series State GraphQL/JSON** payloads (`objectives: [{ type, completionCount, completedFirst }]`, `draftActions`, `team.won`, `netWorth`, `clock.currentSeconds`, `character.name`, `killAssistsGiven`) and simplified scrim JSON exports.
   - Computes Win Rate, Avg Gold Diff @ 15m (marked `N/A` honestly when 15m snapshots are absent), First Dragon / First Baron % (strictly bounded ≤ 100% per game), Avg Voidgrubs/Dragons, Early vs Late Game split, Champion Pool Shannon Entropy (bits), Macro Archetype classification, and Top Target Bans.
   - Supports **pasting custom GRID JSON exports** or running an **optional live GRID Open Access GraphQL query** (`api-op.grid.gg`) with a memory-only `x-api-key` (`autoComplete="off"`, never persisted).

4. **Cross-Language Parity & JetBrains Qodana Verification**
   - Both the Python CLI (`fearless_pulse/`) and browser TypeScript engine (`src/`) share canonical `data/champions.json` and `data/sample_grid_series.json`, aligned half-up rounding, and Unicode codepoint tie-breaking verified by automated cross-language parity tests.
   - GitHub Actions runs **JetBrains Qodana Python Community** (`qodana.yaml`, `failureConditions.severityThresholds.any: 0`) on every commit alongside full Python and TypeScript test suites.

---

## Honest Scope & Riot Games IP Notice

- **Benchmark Dataset**: The preloaded scouting series (`data/sample_grid_series.json`) are explicitly labeled **Synthetic Pro Benchmark Scrims** formatted in official GRID Series State schema for zero-setup offline evaluation; coaches can load official GRID JSON files or supply their own GRID Open Access key for live tournament series.
- **No Copyrighted Assets**: FearlessPulse uses original text-only tactical UI and abstract icons — zero copyrighted Riot Games splash art or trademarks.

---

## Quickstart (PyCharm / WebStorm / Terminal)

```bash
# Python CLI & tests (zero external runtime dependencies)
python -m unittest discover -s tests/py -v
python -m fearless_pulse.cli scout
python -m fearless_pulse.cli evaluate --blue Rumble,Vi,Ahri,Kaisa,Rell --red Ornn,Sejuani,Azir,Xayah,Rakan

# Web Studio & cross-language parity tests
npm ci
npm run typecheck
npm test
npm run build
```

License: **MIT**
