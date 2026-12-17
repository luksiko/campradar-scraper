# CampRadar External Scraper Service (Render Free)

Zero-dependency Node 20+ microservice that scrapes regional camper relocation feeds outside Cloudflare Worker subrequest limits and pushes normalized offers into `POST /api/internal/ingest-offers` on `https://campradar.org`.

## Endpoints

- `GET /health` — returns `{ ok: true, service: "campradar-scraper", regions: ["sa"], uptimeSec }`
- `POST /sync/sa` or `GET /sync/sa` — triggers a South America sync (Wicked South America + Yeti Campers + Imoova SA)
  - Yeti Campers is read from its public Supabase feed (`relocalizaciones_publicas`, `tarifas`, `temporadas`); the publishable anon key is embedded in `https://yeticampers.com/deals/`. Prices are computed in CLP with the same formula the site uses.
  - Imoova is deliberately excluded from stale deactivation because it also supplies EU offers.
  - Auth header required: `X-Sync-Secret: <SCRAPER_SECRET>` or `Authorization: Bearer <SCRAPER_SECRET>`
  - Default mode returns `202 Accepted` immediately so cold-start / slow upstream calls never time out triggers.
  - Append `?wait=1` for manual tests to wait and receive the full ingest summary.

## 3-Step Setup (Cloudflare Cron + Render Free, $0/mo)

### 1. Set secrets on Cloudflare Worker
Generate two random secrets (e.g. `openssl rand -hex 32`):

```bash
cd flatback/worker
npx wrangler secret put INGEST_SECRET
npx wrangler secret put SCRAPER_SECRET
```

### 2. Deploy this directory to Render Free
1. Create a **New Web Service** on Render connected to the `flatback` Git repository (or apply `render.yaml`).
2. Set:
   - **Root Directory:** `scraper-service` (leave blank if deploying from a standalone repo)
   - **Runtime:** `Node` (Node >= 20)
   - **Build Command:** leave empty
   - **Start Command:** `npm start`
   - **Instance Type:** `Free`
   - **Health Check Path:** `/health`
3. Add Environment Variables:
   - `SCRAPER_SECRET`: exact same value set in Cloudflare Worker
   - `INGEST_SECRET`: exact same value set in Cloudflare Worker
   - `CAMPRADAR_INGEST_URL`: `https://campradar.org/api/internal/ingest-offers`

### 3. Enable scheduled triggers in CampRadar Admin UI
1. Open the CampRadar **Admin** tab (`Providers -> South America: Wicked, Yeti, Imoova`).
2. Paste your Render service URL (`https://<your-service>.onrender.com`) and save it.
3. Choose the sync interval (`6h`, `12h`, or `24h`) and enable the **Auto-sync Render** toggle.
4. Click **Sync now** to verify immediately (first cold start takes ~30-50s).

> Optional fallback: you can also trigger `POST https://<your-service>.onrender.com/sync/sa` via `cron-job.org` with header `X-Sync-Secret: <SCRAPER_SECRET>`.
