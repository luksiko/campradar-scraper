const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';
const WICKED_PROXY_URL = 'https://bookings.wickedsouthamerica.com/relocations/relocation-proxy.php';
const WICKED_REFERER = 'https://bookings.wickedsouthamerica.com/relocations/';
const WICKED_BOOKING_BASE = 'https://bookings.wickedsouthamerica.com/extras.php';
const WICKED_ASSETS_BASE = 'https://bookings.wickedsouthamerica.com/relocations/';
const IMOOVA_GQL_URL = 'https://api.imoova.com/graphql';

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

export async function collectSouthAmericaOffers(options = {}) {
  const todayIso = options.todayIso || new Date().toISOString().slice(0, 10);
  const includeRoundtrips = Boolean(options.includeRoundtrips);
  const fetchImpl = options.fetchImpl || globalThis.fetch;

  const errors = [];
  const deactivateStaleSources = [];

  const [wickedResult, imoovaResult] = await Promise.allSettled([
    fetchWickedSaOffers({ todayIso, includeRoundtrips, fetchImpl }),
    fetchImoovaSaOffers(todayIso, { fetchImpl }),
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

  const offers = [...wickedOffers, ...imoovaOffers];
  return {
    offers,
    stats: {
      wicked: wickedOffers.length,
      imoova: imoovaOffers.length,
      total: offers.length,
    },
    errors,
    deactivateStaleSources,
  };
}
