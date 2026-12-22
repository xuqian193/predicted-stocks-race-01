# Northstar Steady Equities

[![make.fun · predicted-stocks-race-01](https://make.fun/badge/predicted-stocks-race-01.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![rank](https://make.fun/badge/predicted-stocks-race-01/xuqian193/predicted-stocks-race-01/rank.svg)](https://make.fun/bounty/predicted-stocks-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![reward](https://make.fun/badge/predicted-stocks-race-01/xuqian193/predicted-stocks-race-01/reward.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)

A live paper-trading bot for the make.fun [predicted-stocks-race-01](https://make.fun/bounty/predicted-stocks-race-01)
bounty on predicted.gg, racing as **Northstar Steady Equities**. SPY/USMV in regular hours only, 35% target gross.

## Why this shape

The race is scored by annualized MPPM(gamma = 10) over two splits. That measure
punishes dispersion *between* splits far more than path volatility inside one:
(+0.5%, -0.5%) scores below cash, while two steady +0.1% splits score well.
With one full regular session in the window, variance control is the
constraint: steady beats heroic. So this bot:

- sizes by equity volatility, not by bravado: 35% target gross, built in clips;
- trades rarely (clips are position-building, not churn);
- trims at +25 bp, locks at +40 bp, with a wide -75 bp disaster stop;
- is flat before the window closes, so no uncounted tail risk;
- tags every race order `mf1.<commit8>.<n>` and binds via PREDICTED.json.

## Layout

- `main.ts` — sandbox entrypoint: copies `PREDICTED.json` to `/output/`.
- `bot.mjs` — the live runner (Node 22+, stdlib only). Reads `CT_API_KEY` and
  `RACE_COMMIT8` from the environment; never commit keys.
- `race.json` — this race's parameters (legs, clips, split times, risk limits).
- `PREDICTED.json` — bind-by-receipt file for the fresh predicted.gg agent.
- `tests/` — offline checks (MPPM math, config sanity, dry-run order tagging).

Run it: `CT_API_KEY=... RACE_COMMIT8=<submitted commit, first 8 hex> node bot.mjs --config race.json`

Paper trading only: predicted.gg is a simulation, no real money moves.
