const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';
const WICKED_PROXY_URL = 'https://bookings.wickedsouthamerica.com/relocations/relocation-proxy.php';
const WICKED_REFERER = 'https://bookings.wickedsouthamerica.com/relocations/';
const WICKED_BOOKING_BASE = 'https://bookings.wickedsouthamerica.com/extras.php';
const WICKED_ASSETS_BASE = 'https://bookings.wickedsouthamerica.com/relocations/';
const IMOOVA_GQL_URL = 'https://api.imoova.com/graphql';
const YETI_SUPABASE_URL = 'https://ozzmbuxgznilvudqqydz.supabase.co';
// Publishable (anon) key embedded in https://yeticampers.com/deals/ — public by design.
const YETI_SUPABASE_KEY = 'sb_publishable_5XGk9KvpTa4UHzPfY_anKA_Wtpmkh4X';
const YETI_DEAL_URL = 'https://yeticampers.com/deal/';
const YETI_VEHICLE_NAMES = {
  nomad: 'Nomad 4x4 Camper',
  xcape: 'Yeti XCape Trailer',
  xcape_camper: 'XCape Camper',
};

const SA_CITY_COUNTRY = {
  santiago: 'CL',
  'puerto-varas': 'CL',
  'puerto-montt': 'CL',
  'punta-arenas': 'CL',
  valparaiso: 'CL',
  antofagasta: 'CL',
  calama: 'CL',
  coyhaique: 'CL',
  'puerto-natales': 'CL',
  'buenos-aires': 'AR',
  bariloche: 'AR',
  'san-carlos-de-bariloche': 'AR',
  'san-martin-de-los-andes': 'AR',
  'el-calafate': 'AR',
  'el-chalten': 'AR',
  ushuaia: 'AR',
  mendoza: 'AR',
  salta: 'AR',
  cordoba: 'AR',
  rosario: 'AR',
  esquel: 'AR',
};

export function normalizeCityKey(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function lookupSaCountry(cityName, fallbackCurrency = '') {
  const key = normalizeCityKey(cityName);
  if (key && SA_CITY_COUNTRY[key]) return SA_CITY_COUNTRY[key];
  for (const [k, country] of Object.entries(SA_CITY_COUNTRY)) {
    if (key && (key.startsWith(`${k}-`) || key.includes(k))) return country;
  }
  const curr = String(fallbackCurrency || '').toUpperCase();
  if (curr === 'CLP') return 'CL';
  if (curr === 'ARS') return 'AR';
  return '';
}

function toDdMmYyyy(isoDate) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  return `${m[3]}/${m[2]}/${m[1]}`;
}

export function parseWickedRelocationOffer(item, options = {}) {
  const todayIso = options.todayIso || new Date().toISOString().slice(0, 10);
  const includeRoundtrips = Boolean(options.includeRoundtrips);
  if (!item || typeof item !== 'object') return null;

  const origin = String(item.pickuplocationname || '').trim();
  const destination = String(item.dropofflocationname || '').trim();
  if (!origin || !destination) return null;

  const isRoundtrip = normalizeCityKey(origin) === normalizeCityKey(destination);
  if (isRoundtrip && !includeRoundtrips) return null;

  const pickupDate = String(item.effective_pickupfrom || item.pickupdatefrom || '').slice(0, 10);
  const returnDate = String(item.dropoffdate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(pickupDate) || !/^\d{4}-\d{2}-\d{2}$/.test(returnDate)) return null;
  if (pickupDate < todayIso || returnDate < pickupDate) return null;

  const price = Number(item.dailyrate);
  const currency = String(item.currency || 'EUR').trim().toUpperCase();
  if (!Number.isFinite(price) || price <= 0 || !/^[A-Z]{3}$/.test(currency)) return null;

  const offerId = String(item.relocationspecialid || item.id || '').trim();
  if (!offerId) return null;

  const originCountry = lookupSaCountry(origin, currency) || 'CL';
  const destinationCountry = lookupSaCountry(destination, currency) || 'CL';

  let bookingUrl = 'https://wickedsouthamerica.com/relocation-offers/';
  if (item.pickuplocationid && item.dropofflocationid && item.vehiclecategoryid) {
    const params = new URLSearchParams({
      relocationspecialid: offerId,
      PickupLocationID: String(item.pickuplocationid),
      DropOffLocationID: String(item.dropofflocationid),
      vehiclecategoryid: String(item.vehiclecategoryid),
      PickupDate: toDdMmYyyy(pickupDate),
      ReturnDate: toDdMmYyyy(returnDate),
      PickupTime: '10:00',
      ReturnTime: '10:00',
      Age: '8',
    });
    bookingUrl = `${WICKED_BOOKING_BASE}?${params.toString()}`;
  }

  const rawImg = String(item.imageurl || '').trim();
  const imageUrl = rawImg
    ? (rawImg.startsWith('http://') || rawImg.startsWith('https://')
      ? rawImg
      : `${WICKED_ASSETS_BASE}${rawImg.replace(/^\/+/, '')}`)
    : undefined;

  const vehicle = String(item.vehiclecategoryname || 'Wicked Camper').trim();

  return {
    source: 'wickedsouthamerica',
    offer_id: offerId,
    vehicle,
    origin,
    origin_country: originCountry,
    destination,
    destination_country: destinationCountry,
    pickup_date: pickupDate,
    return_date: returnDate,
    price,
    currency,
    booking_url: bookingUrl,
    image_url: imageUrl,
    is_daily_price: true,
    raw_json: JSON.stringify({
      source: 'RCM_LIVE',
      image_url: imageUrl,
      description: item.description || '',
      maxdays: item.maxdays ?? null,
      fee: item.fee ?? 0,
    }),
  };
}

export async function fetchWickedSaOffers(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  let res;
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      res = await fetchImpl(WICKED_PROXY_URL, {
        headers: {
          'User-Agent': CHROME_UA,
          Referer: WICKED_REFERER,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(25000),
      });
      if (res.ok) break;
      lastErr = new Error(`Wicked South America HTTP ${res.status}`);
      await res.body?.cancel().catch(() => {});
    } catch (err) {
      lastErr = err;
    }
  }
  if (!res || !res.ok) {
    throw lastErr || new Error('Wicked South America fetch failed');
  }
  const payload = await res.json();
  const rows = Array.isArray(payload?.results) ? payload.results : [];
  return rows.map((row) => parseWickedRelocationOffer(row, options)).filter(Boolean);
}

async function isImoovaDealAvailable(id, fetchImpl = globalThis.fetch) {
  try {
    const res = await fetchImpl(`https://www.imoova.com/relocations/${id}`, {
      method: 'GET',
      headers: { 'User-Agent': CHROME_UA },
      redirect: 'follow',
      signal: AbortSignal.timeout(8000),
    });
    const ok = res.ok && !String(res.url || '').includes('deal_unavailable=true');
    await res.body?.cancel().catch(() => {});
    return ok;
  } catch {
    return false;
  }
}

export async function fetchImoovaSaOffers(todayIso, options = {}) {
  const safeTodayIso = /^\d{4}-\d{2}-\d{2}$/.test(String(todayIso || ''))
    ? String(todayIso)
    : new Date().toISOString().slice(0, 10);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const q = `query GetRelocations { relocations(first: 200, page: 1, where: {AND: [{column: AVAILABLE_FROM_DATE, operator: GTE, value: "${safeTodayIso}"}]}) { data { id name available_from_date available_to_date hire_unit_rate retail_rate currency vehicle { name } departureCity { id name slug } deliveryCity { id name slug } } } }`;
  const res = await fetchImpl(IMOOVA_GQL_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://www.imoova.com',
      'User-Agent': CHROME_UA,
    },
    body: JSON.stringify({ query: q, operationName: 'GetRelocations' }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    throw new Error(`Imoova GraphQL HTTP ${res.status}`);
  }
  const data = await res.json().catch(() => null);
  const items = Array.isArray(data?.data?.relocations?.data) ? data.data.relocations.data : [];
  const out = [];
  for (const item of items) {
    const curr = String(item.currency || '').toUpperCase();
    const depName = String(item.departureCity?.name || '').trim();
    const delName = String(item.deliveryCity?.name || '').trim();
    const depCountry = lookupSaCountry(depName, curr);
    const delCountry = lookupSaCountry(delName, curr);
    if (!depCountry && !delCountry && curr !== 'CLP' && curr !== 'ARS') continue;

    const rawPrice = item.hire_unit_rate ?? item.retail_rate;
    const price = rawPrice != null ? Math.round(Number(rawPrice)) / 100 : NaN;
    if (!Number.isFinite(price) || price <= 0) continue;

    const pickupDate = String(item.available_from_date || '').slice(0, 10);
    const returnDate = String(item.available_to_date || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(pickupDate) || returnDate < pickupDate || pickupDate < todayIso) continue;

    if (!(await isImoovaDealAvailable(item.id, fetchImpl))) continue;

    out.push({
      source: 'imoova',
      offer_id: String(item.id),
      vehicle: item.vehicle?.name || item.name || 'Imoova Camper',
      origin: depName,
      origin_country: depCountry || 'CL',
      destination: delName,
      destination_country: delCountry || depCountry || 'CL',
      pickup_date: pickupDate,
      return_date: returnDate,
      price,
      currency: curr,
      booking_url: `https://www.imoova.com/relocations/${item.id}?via=campradar`,
      image_url: undefined,
      is_daily_price: item.hire_unit_rate != null,
      raw_json: JSON.stringify(item),
    });
  }
  return out;
}

function addDaysIso(isoDate, days) {
  const m = String(isoDate || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function inclusiveDaysIso(startIso, endIso) {
  const a = Date.parse(`${startIso}T00:00:00Z`);
  const b = Date.parse(`${endIso}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86400000) + 1;
}

// Mirrors the client-side pricing in yeticampers.com/_astro/deal-cliente.*.js:
// sum the daily rate for every day of the trip (season comes from the month,
// "corta" < 15 days vs "larga" >= 15), then apply desc_tarifa_pct.
export function computeYetiDealPrice(deal, tarifas, temporadas, dias) {
  const seasonByMonth = new Map();
  for (const row of temporadas || []) {
    const mes = Number(row?.mes);
    if (mes >= 1 && mes <= 12 && row?.temporada) {
      seasonByMonth.set(mes, String(row.temporada).toLowerCase());
    }
  }
  const rateByKey = new Map();
  for (const row of tarifas || []) {
    const price = Number(row?.precio);
    if (!Number.isFinite(price)) continue;
    const key = [
      String(row?.vehiculo || '').toLowerCase(),
      String(row?.temporada || '').toLowerCase(),
      String(row?.duracion || '').toLowerCase(),
    ].join('|');
    rateByKey.set(key, price);
  }

  const vehiculo = String(deal?.vehiculo || 'nomad').toLowerCase();
  const duracion = dias >= 15 ? 'larga' : 'corta';
  let total = 0;
  for (let i = 0; i < dias; i++) {
    const iso = addDaysIso(deal?.fecha_desde, i);
    const month = Number(iso.slice(5, 7));
    const season = seasonByMonth.get(month) || 'low';
    const rate = rateByKey.get(`${vehiculo}|${season}|${duracion}`);
    // The site falls back to 0 for a missing rate rather than dropping the deal.
    total += Number.isFinite(rate) ? rate : 0;
  }

  const rawPct = Number(deal?.desc_tarifa_pct || 0);
  const pct = Number.isFinite(rawPct) ? Math.max(0, Math.min(100, rawPct)) : 0;
  return Math.round(total * (1 - pct / 100));
}

export function parseYetiRelocationOffer(item, options = {}) {
  const todayIso = options.todayIso || new Date().toISOString().slice(0, 10);
  const tarifas = Array.isArray(options.tarifas) ? options.tarifas : [];
  const temporadas = Array.isArray(options.temporadas) ? options.temporadas : [];
  if (!item || typeof item !== 'object' || item.activa !== true) return null;

  const tipo = String(item.tipo || 'relocation').toLowerCase();
  if (tipo !== 'relocation' && tipo !== 'flash') return null;

  const origin = String(item.origen || '').trim();
  const destination = String(item.destino || '').trim();
  if (!origin || !destination) return null;
  const isRoundtrip = normalizeCityKey(origin) === normalizeCityKey(destination);
  if (isRoundtrip && !options.includeRoundtrips) return null;

  const windowStart = String(item.fecha_desde || '').slice(0, 10);
  const windowEnd = String(item.fecha_hasta || item.fecha_desde || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(windowStart) || !/^\d{4}-\d{2}-\d{2}$/.test(windowEnd)) return null;
  if (windowEnd < windowStart) return null;

  // fecha_desde..fecha_hasta is the range of possible departure dates, not the trip length.
  const pickupDate = windowStart < todayIso ? todayIso : windowStart;
  if (pickupDate > windowEnd) return null;

  const windowDays = inclusiveDaysIso(windowStart, windowEnd);
  const maxDays = item.dias_max == null ? windowDays : Number(item.dias_max);
  const minDaysRaw = item.dias_min == null ? 1 : Number(item.dias_min);
  if (!Number.isFinite(maxDays) || !Number.isFinite(minDaysRaw) || maxDays < 1 || windowDays < 1) return null;
  const minDays = Math.max(1, Math.min(minDaysRaw, maxDays));
  const safeMaxDays = Math.min(maxDays, 90);

  // The site picks the cheapest duration between dias_min and dias_max.
  let best = null;
  for (let dias = minDays; dias <= safeMaxDays; dias++) {
    const price = computeYetiDealPrice({ ...item, fecha_desde: pickupDate }, tarifas, temporadas, dias);
    if (price == null || price <= 0) continue;
    if (!best || price < best.price) best = { dias, price };
  }
  if (!best) return null;

  const returnDate = addDaysIso(pickupDate, best.dias - 1);
  if (!returnDate || returnDate < pickupDate) return null;

  const offerId = String(item.id || '').trim();
  if (!offerId) return null;

  const currency = 'CLP';
  const rawImg = String(item.foto_url || item.foto || '').trim();
  const imageUrl = /^https:\/\//i.test(rawImg) ? rawImg : undefined;
  const vehiculoKey = String(item.vehiculo || '').toLowerCase();

  return {
    source: 'yeticampers',
    offer_id: offerId,
    vehicle: YETI_VEHICLE_NAMES[vehiculoKey] || String(item.vehiculo || 'Yeti Camper').trim(),
    origin,
    origin_country: lookupSaCountry(origin, currency) || 'CL',
    destination,
    destination_country: lookupSaCountry(destination, currency) || 'CL',
    pickup_date: pickupDate,
    return_date: returnDate,
    price: best.price,
    currency,
    booking_url: `${YETI_DEAL_URL}?id=${encodeURIComponent(offerId)}`,
    image_url: imageUrl,
    is_daily_price: false,
    raw_json: JSON.stringify({ ...item, pickup_date: pickupDate, dias: best.dias, total_clp: best.price }),
  };
}

async function yetiFetchJson(path, fetchImpl) {
  const res = await fetchImpl(`${YETI_SUPABASE_URL}${path}`, {
    headers: {
      apikey: YETI_SUPABASE_KEY,
      Authorization: `Bearer ${YETI_SUPABASE_KEY}`,
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    await res.body?.cancel().catch(() => {});
    throw new Error(`Yeti Campers HTTP ${res.status} (${path.split('?')[0]}): ${text.slice(0, 200)}`);
  }
  return res.json();
}

export async function fetchYetiSaOffers(todayIso, options = {}) {
  const safeTodayIso = /^\d{4}-\d{2}-\d{2}$/.test(String(todayIso || ''))
    ? String(todayIso)
    : new Date().toISOString().slice(0, 10);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const [deals, tarifas, temporadas] = await Promise.all([
    yetiFetchJson('/rest/v1/relocalizaciones_publicas?activa=eq.true&order=fecha_desde.asc&select=*', fetchImpl),
    yetiFetchJson('/rest/v1/tarifas?select=*', fetchImpl),
    yetiFetchJson('/rest/v1/temporadas?select=mes,nombre,temporada&order=mes', fetchImpl),
  ]);
  if (!Array.isArray(deals) || !Array.isArray(tarifas) || !Array.isArray(temporadas)) {
    throw new Error('Yeti Campers returned an unexpected Supabase payload');
  }
  return deals
    .map((item) => parseYetiRelocationOffer(item, {
      todayIso: safeTodayIso,
      tarifas,
      temporadas,
      includeRoundtrips: Boolean(options.includeRoundtrips),
    }))
    .filter(Boolean);
}

export async function collectSouthAmericaOffers(options = {}) {
  const todayIso = options.todayIso || new Date().toISOString().slice(0, 10);
  const includeRoundtrips = Boolean(options.includeRoundtrips);
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const errors = [];
  const deactivateStaleSources = [];

  const [wickedResult, imoovaResult, yetiResult] = await Promise.allSettled([
    fetchWickedSaOffers({ todayIso, includeRoundtrips, fetchImpl }),
    fetchImoovaSaOffers(todayIso, { fetchImpl }),
    fetchYetiSaOffers(todayIso, { includeRoundtrips, fetchImpl }),
  ]);

  let wickedOffers = [];
  if (wickedResult.status === 'fulfilled') {
    wickedOffers = wickedResult.value;
    // Only mark wickedsouthamerica eligible for stale cleanup when upstream succeeded.
    deactivateStaleSources.push('wickedsouthamerica');
  } else {
    errors.push(`wickedsouthamerica: ${wickedResult.reason?.message || String(wickedResult.reason)}`);
  }

  let imoovaOffers = [];
  if (imoovaResult.status === 'fulfilled') {
    imoovaOffers = imoovaResult.value;
  } else {
    errors.push(`imoova_sa: ${imoovaResult.reason?.message || String(imoovaResult.reason)}`);
  }

  let yetiOffers = [];
  if (yetiResult.status === 'fulfilled') {
    yetiOffers = yetiResult.value;
    // Only mark yeticampers eligible for stale cleanup when upstream succeeded.
    deactivateStaleSources.push('yeticampers');
  } else {
    errors.push(`yeticampers: ${yetiResult.reason?.message || String(yetiResult.reason)}`);
  }

  const offers = [...wickedOffers, ...imoovaOffers, ...yetiOffers];
  return {
    offers,
    stats: {
      wicked: wickedOffers.length,
      imoova: imoovaOffers.length,
      yeti: yetiOffers.length,
      total: offers.length,
    },
    errors,
    deactivateStaleSources,
  };
}
