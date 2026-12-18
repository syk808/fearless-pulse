# FearlessPulse — Pro LoL Fearless Draft Simulator, Win-Probability & GRID Macro Scouting Desk

**Built for the Cloud9 × JetBrains: Sky's The Limit Hackathon 2026 (Category 2: League of Legends Macro Scouting & Draft Management System).**

FearlessPulse replaces ad-hoc coaching spreadsheets with a deterministic **Bo3 / Bo5 Fearless Draft simulator**, an **explainable 5-component log-odds win-probability & next-turn EV advisor**, and an **automated GRID Series State macro scouting analyzer** — powered by a dual-runtime **Python 3.12 + TypeScript** engine verified by cross-language parity tests and **JetBrains Qodana** CI inspection.

- **Live Web Coaching Studio**: https://syk808.github.io/fearless-pulse/
- **Open-Source License**: MIT (`LICENSE`)
- **JetBrains Tooling**: Official JetBrains Qodana (`jetbrains/qodana-python-community` via `qodana.yaml` + `JetBrains/qodana-action` in CI) + native PyCharm / WebStorm project layout.

---

## Key Capabilities for Pro LoL Coaching Staff

1. **Official 20-Step Bo3 / Bo5 Fearless Draft Board**
   - Enforces the exact tournament sequence (`Ban1 × 6 → Pick1 × 6 → Ban2 × 4 → Pick2 × 4`) and cross-game **Fearless Draft lockouts** (all 10 picked champions permanently lock across subsequent games in the series, with automatic side swap).
   - Tracks **Role Pool Depletion** (`TOP / JGL / MID / BOT / SUP` remaining vs locked) and **Flex-Pick Concealment** during Pick Phase 1.
   - Exports a formatted Markdown **Coach Prep Brief** (`Export Coach Brief (.md)`) in one click.

2. **Explainable 5-Component Bayesian Log-Odds Win-Probability & EV Advisor**
   - Computes $P(\text{Blue Win}) = \sigma(\beta_{\text{side}} + \Delta_{\text{base}} + \Delta_{\text{synergy}} + \Delta_{\text{counter}} + \Delta_{\text{balance}})$ across 40 pro-meta champions, 20 duo synergies, 20 matchup/teamfight counters, damage-profile diversity, engage/frontline floors, and duplicate-role penalties.
   - Ranks the **Top-5 Next Picks** (maximizing side Δ Win%) or **Top-5 Target Bans** (denying the opponent's highest-EV open picks) strictly under active Fearless lockouts.

3. **GRID Series State Schema Importer & Automated Macro Scouting**
   - Normalizes official **GRID Series State GraphQL/JSON** payloads (`series -> games -> teams -> bans / objectives / players`) and computes Win Rate, Avg Gold Diff @ 15m, First Dragon %, First Baron %, Avg Voidgrubs/Dragons, Early vs Late Game split, Champion Pool Shannon Entropy (bits), Macro Archetype classification, and Top Target Bans.
   - Supports **pasting custom GRID JSON exports** or running an **optional live GRID Open Access GraphQL query** (`api-op.grid.gg`) with a memory-only `x-api-key` (`autoComplete="off"`, never persisted).

4. **Cross-Language Parity & JetBrains Qodana Verification**
   - Both the Python CLI (`fearless_pulse/`) and browser TypeScript engine (`src/`) share canonical `data/champions.json` and `data/sample_grid_series.json` and pass automated cross-language parity tests matching to 4 decimal places.
   - GitHub Actions runs **JetBrains Qodana Python Community** (`qodana.yaml`) on every commit alongside Python unit tests (`5/5`) and TypeScript + parity tests (`4/4`).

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
