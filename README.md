# Skalio Optimizer

Multi-user web app for RSOC / search-arbitrage media buyers on the Skalio API.
**Phase 1 (this build): Suggestions** — read-only. It reads each buyer's active
campaigns, runs the Target ROAS rule engine, and shows recommended actions
(push / raise Target ROAS / reduce / close). Nothing is changed automatically yet.

See `../PROJECT_PLAN.md` for the full plan, API reference, and rule logic (section 6).

## Stack
- **server/** — Node + Express. Serves the API and the built React app. Talks to Skalio.
- **client/** — React + Vite. Sidebar dashboard (Suggestions · Optimization bot · AI launch), light/dark.
- **config/users.json** — maps website logins to each buyer's Skalio token (gitignored).

Phase 1 needs no database — it's stateless reads + compute. Postgres arrives in Phase 2
(rules, toggles, bot state, audit log).

## Run locally
```bash
# 1. install + configure
npm install
cp .env.example .env                 # set SESSION_SECRET
cp config/users.example.json config/users.json   # paste each buyer's Skalio token + password

# 2. dev (two terminals)
npm run dev:server                   # API on :8080
npm run dev:client                   # UI on :5173 (proxies /api -> :8080)

# 3. or production-style (one service)
npm run build:client                 # builds client/dist
npm start                            # server serves API + UI on :8080
```

Log in with a username/password from `config/users.json`.

## Test
```bash
npm test         # runs the rule-engine unit tests
```

## Deploy (Render)
1. Push this folder to a **private GitHub repo**.
2. Render → New **Web Service** → connect the repo.
   - Build command: `npm install && npm run build:client`
   - Start command: `npm start`
   - Tier: **Starter** (always-on — needed for the Phase 2 bot loop).
3. Add env vars from `.env.example` (`SESSION_SECRET`, etc.).
4. Provide `config/users.json` (Render Secret File, or move users to Postgres in Phase 2).

## How suggestions are computed
For each active campaign the engine pulls 8 days of day-by-day data and applies
section 6 of the plan: green day = ROI > 30%; two green days while spending ≥80% of
budget → push (budget + Target ROAS together); 2 losing days → reduce; 3 → close;
weak-but-spending → raise Target ROAS. All thresholds live in `DEFAULT_PARAMS`
(`server/ruleEngine.js`) and become editable per-user rules in Phase 2.
