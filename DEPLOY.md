# Deploying Skalio Optimizer to Render

One **Web Service** (Starter, always-on) serves the API and the built React client.
Per-buyer **state** lives on a small **Persistent Disk** so it survives deploys/restarts.
Buyer **accounts** (`users.json`) are provided as a **Secret File**.

---

## 1. Create the Web Service

- Render Dashboard → **New → Web Service** → connect this repo.
- **Root Directory:** `skalio-optimizer` (the folder with `package.json`).
- **Runtime:** Node
- **Plan:** **Starter** (always-on; does not sleep).
- **Build Command:**
  ```
  npm install && npm run build:client
  ```
- **Start Command:**
  ```
  npm start
  ```
- Render sets `PORT` automatically — the app already reads it. **Do not** set PORT yourself.

`npm install` pulls `sharp` (image downscaling) — it ships prebuilt Linux binaries, so it just works on Render.

---

## 2. Add the Persistent Disk (for state)

Service → **Settings → Disks → Add Disk**:

- **Name:** `data`
- **Mount Path:** `/data`
- **Size:** `1 GB` (plenty; state is a few KB per buyer)

> Note: a disk pins the service to one instance and does a brief restart on deploy (no zero-downtime). That's expected and fine here.

---

## 3. Add the accounts file as a Secret File

Service → **Environment → Secret Files → Add Secret File**:

- **Filename:** `users.json`
- **Contents:** paste the full contents of your local `skalio-optimizer/config/users.json`
  (the file with each buyer's `skalioToken`, `buyerCode`, `adAccountIds`, `skalioUserId`).

Render mounts secret files at `/etc/secrets/<filename>`, so this becomes `/etc/secrets/users.json`.

---

## 4. Environment variables

Service → **Environment → Environment Variables**. You can bulk-paste from your local
`.env` (skip `PORT`). Then add the four deploy-specific ones at the bottom.

From your `.env`:
```
SESSION_SECRET=...
SKALIO_BASE_URL=https://skalio-487118111089.europe-west1.run.app
HISTORY_DAYS=8
BOT_TIMEZONE=Europe/Skopje
TELEGRAM_BOT_TOKEN=...
TELEGRAM_BOT_USERNAME=agrsmkdbot
GROQ_API_KEY=...
GROQ_VISION_MODEL=meta-llama/llama-4-scout-17b-16e-instruct
```

Add for Render (point storage at the disk + secret file, open up the paid Groq limits):
```
USERS_FILE=/etc/secrets/users.json
STATE_DIR=/data/state
VISION_MAX_TPM=280000
VISION_MAX_CONCURRENT=8
VISION_MAX_RPM=120
GEO_MODEL=llama-3.1-8b-instant
```

Do **not** set `PORT`.

---

## 5. Deploy & verify

1. **Create / Deploy** the service. Watch the build log for `build:client` finishing.
2. Open the Render URL → log in with a buyer's username/password.
3. Quick smoke test:
   - **Suggestions** loads (confirms Skalio token + data work).
   - **Optimization Bot** page loads rules.
   - **AI Launch → Preview** returns campaigns (confirms ad-spy + Groq vision).
   - Connect **Telegram** from Settings and send a test message.
4. On the **first real AI Launch**, open the browser Network tab and glance at the
   `createAIcampaign` request to confirm Skalio accepts the manual-text + hybrid-fix
   payload as built (one-time check).

---

## 6. Adding the 3 more buyers (later)

Edit the **Secret File** `users.json` (add their records), then **Manual Deploy → Clear
build cache & deploy**, or just restart — the app reloads accounts on start. Each buyer
needs their own `skalioToken`, `buyerCode`, `adAccountIds`, `skalioUserId` (collected from
their own Skalio dashboard network requests).

---

## Notes

- **State that persists on `/data`:** dedupe history (so you don't relaunch the same
  keywords), bot Off/Test/Live mode, audit log, Telegram connections, launch log.
- **Postgres later:** when scale needs it, the file store swaps to Postgres and a
  migration script imports `users.json` + `/data/state/*.json` automatically — no manual
  transfer.
- **Cost:** Starter (~$7/mo) + 1 GB disk (~$0.25/mo) + Groq usage (~$5/mo at 1k images/day,
  ~$49/mo at 10k/day with downscaling).
