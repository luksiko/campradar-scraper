import crypto from 'node:crypto';
import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { collectSouthAmericaOffers } from './collectors/south-america.mjs';

export const DEFAULT_INGEST_URL = 'https://campradar.org/api/internal/ingest-offers';

export const COLLECTORS = {
  sa: collectSouthAmericaOffers,
};

export function timingSafeEqualStrings(a, b) {
  const strA = String(a || '');
  const strB = String(b || '');
  const hashA = crypto.createHash('sha256').update(strA).digest();
  const hashB = crypto.createHash('sha256').update(strB).digest();
  return crypto.timingSafeEqual(hashA, hashB) && strA.length === strB.length;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function extractRequestSecret(headers) {
  const auth = headers.authorization || headers.Authorization;
  if (typeof auth === 'string') {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]) return match[1].trim();
  }
  const customHeader = headers['x-sync-secret'] || headers['X-Sync-Secret'];
  if (typeof customHeader === 'string' && customHeader.trim()) {
    return customHeader.trim();
  }
  return '';
}

export async function pushOffersToCampRadar({
  ingestUrl,
  ingestSecret,
  offers,
  deactivateStaleSources = [],
  fetchImpl = globalThis.fetch,
}) {
  const res = await fetchImpl(ingestUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ingestSecret}`,
    },
    body: JSON.stringify({
      offers,
      deactivateStaleSources,
    }),
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
  });
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => {});
    const err = new Error(`Ingest redirect not allowed (HTTP ${res.status})`);
    err.statusCode = res.status;
    throw err;
  }
  const text = await res.text();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = { raw: text.slice(0, 300) };
  }
  if (!res.ok) {
    const err = new Error(`Ingest HTTP ${res.status}: ${JSON.stringify(parsed)}`);
    err.statusCode = res.status;
    throw err;
  }
  return parsed;
}

export function createApp(options = {}) {
  const getEnv = options.getEnv || (() => process.env);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const collectors = options.collectors || COLLECTORS;
  const startedAtMs = Date.now();
  const inFlightRegions = new Map();

  async function runRegionSync(region, { includeRoundtrips = false, todayIso } = {}) {
    const collector = collectors[region];
    if (!collector) {
      throw new Error(`Unknown collector region: ${region}`);
    }
    const env = getEnv();
    const ingestUrl = (env.CAMPRADAR_INGEST_URL || DEFAULT_INGEST_URL).trim();
    const ingestSecret = (env.INGEST_SECRET || '').trim();
    if (!ingestSecret) {
      throw new Error('INGEST_SECRET is not configured');
    }

    const collected = await collector({ includeRoundtrips, todayIso, fetchImpl });
    let offersToPush = collected.offers;
    let deactivateStaleSources = collected.deactivateStaleSources;
    if (offersToPush.length > 200) {
      console.warn(`[scraper:${region}] collected ${offersToPush.length} offers; truncating batch to 200 and skipping stale cleanup`);
      offersToPush = offersToPush.slice(0, 200);
      deactivateStaleSources = [];
    }

    const hasWork = offersToPush.length > 0 || deactivateStaleSources.length > 0;
    const ingest = hasWork
      ? await pushOffersToCampRadar({
          ingestUrl,
          ingestSecret,
          offers: offersToPush,
          deactivateStaleSources,
          fetchImpl,
        })
      : { ok: true, skipped: true, reason: 'nothing_to_ingest' };

    console.log(
      `[scraper:${region}] synced total=${collected.stats?.total ?? 0} pushed=${offersToPush.length} ingested=${ingest?.ingested ?? 0} deactivated=${ingest?.deactivated ?? 0}`
    );

    return {
      ok: true,
      region,
      stats: collected.stats,
      errors: collected.errors,
      deactivateStaleSources,
      ingest,
    };
  }

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method || 'GET').toUpperCase();
      const url = new URL(req.url || '/', 'http://localhost');

      if (url.pathname === '/health' && method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          service: 'campradar-scraper',
          regions: Object.keys(collectors),
          uptimeSec: Math.round((Date.now() - startedAtMs) / 1000),
        });
      }

      const syncMatch = url.pathname.match(/^\/sync\/([a-z0-9_-]+)$/i);
      if (syncMatch && (method === 'POST' || method === 'GET')) {
        const region = syncMatch[1].toLowerCase();
        if (!collectors[region]) {
          return sendJson(res, 404, { ok: false, error: 'unknown_region', region });
        }

        const env = getEnv();
        const scraperSecret = (env.SCRAPER_SECRET || '').trim();
        if (!scraperSecret) {
          return sendJson(res, 503, { ok: false, error: 'scraper_secret_not_configured' });
        }

        const providedSecret = extractRequestSecret(req.headers);
        if (!providedSecret || !timingSafeEqualStrings(providedSecret, scraperSecret)) {
          return sendJson(res, 401, { ok: false, error: 'unauthorized' });
        }

        const ingestSecret = (env.INGEST_SECRET || '').trim();
        if (!ingestSecret) {
          return sendJson(res, 503, { ok: false, error: 'ingest_not_configured' });
        }

        if (inFlightRegions.has(region)) {
          return sendJson(res, 202, { ok: true, status: 'already_running', region });
        }

        const waitSync = url.searchParams.get('wait') === '1';
        const includeRoundtrips = url.searchParams.get('include_roundtrips') === '1';

        const jobPromise = runRegionSync(region, { includeRoundtrips })
          .catch((err) => {
            console.error(`[scraper:${region}] sync failed:`, err?.stack || err?.message || err);
            return { ok: false, region, error: err?.message || String(err) };
          })
          .finally(() => {
            inFlightRegions.delete(region);
          });

        inFlightRegions.set(region, jobPromise);

        if (!waitSync) {
          return sendJson(res, 202, { ok: true, status: 'accepted', region });
        }

        const result = await jobPromise;
        if (!result.ok) {
          return sendJson(res, 502, result);
        }
        return sendJson(res, 200, result);
      }

      return sendJson(res, 404, { ok: false, error: 'not_found' });
    } catch (err) {
      console.error('[campradar-scraper] unhandled request error:', err?.stack || err);
      if (!res.headersSent) {
        return sendJson(res, 500, { ok: false, error: 'internal_error' });
      }
    }
  });

  return { server, runRegionSync };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const { server } = createApp();
  server.listen(port, '0.0.0.0', () => {
    console.log(`[campradar-scraper] listening on 0.0.0.0:${port}`);
  });
}
