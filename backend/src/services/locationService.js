const AppError = require('../errors/AppError');

const NOMINATIM_HEADERS = {
  'Accept-Language': 'en',
  'User-Agent': 'BHAGIRA-WaterApp/1.0 (contact: support@bhagira.com)',
};

const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

function formatAddressParts(address = {}) {
  const street = address.road || address.pedestrian || address.residential || address.footway || address.street;
  const houseAndStreet = street ? [address.house_number || address.housenumber, street].filter(Boolean).join(', ') : null;
  const locality = address.neighbourhood || address.suburb || address.quarter || address.locality || address.district;
  const city = address.city || address.town || address.village || address.municipality || address.county;
  return [...new Set([
    houseAndStreet,
    locality,
    address.suburb,
    city,
    address.postcode,
    address.state,
    address.country,
  ].filter(Boolean))].join(', ');
}

function normalizePhotonFeature(feature, index = 0) {
  const props = feature?.properties || {};
  const coords = feature?.geometry?.coordinates || [];
  const lon = Number(coords[0]);
  const lat = Number(coords[1]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const address = {
    house_number: props.housenumber || undefined,
    road: props.street || undefined,
    neighbourhood: props.locality || props.district || undefined,
    suburb: props.suburb || props.district || undefined,
    city: props.city || props.county || props.state || undefined,
    postcode: props.postcode || undefined,
    state: props.state || undefined,
    country: props.country || undefined,
  };
  const formatted = [
    props.name,
    formatAddressParts(address),
  ].filter(Boolean);
  const displayName = [...new Set(formatted)].join(', ') || `${lat.toFixed(4)}, ${lon.toFixed(4)}`;

  return {
    place_id: `photon_${props.osm_id || index}_${lat.toFixed(5)}_${lon.toFixed(5)}`,
    lat: String(lat),
    lon: String(lon),
    name: props.name || address.suburb || address.city || displayName.split(',')[0],
    display_name: displayName,
    address,
  };
}

function createLocationService({ fetchImpl = globalThis.fetch } = {}) {
  const cache = new Map();

  function getCached(key) {
    const entry = cache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      cache.delete(key);
      return null;
    }
    return entry.value;
  }

  function setCached(key, value) {
    if (cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey) cache.delete(oldestKey);
    }
    cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
  }

  async function search(rawQuery = '') {
    const query = typeof rawQuery === 'string' ? rawQuery.trim() : '';
    if (query.length < 2 || query.length > 200) {
      throw new AppError(400, 'Enter at least 2 characters to search an address.', 'INVALID_LOCATION_QUERY');
    }

    const cacheKey = `search:${query.toLowerCase()}`;
    const cached = getCached(cacheKey);
    if (cached) return cached;

    try {
      const params = new URLSearchParams({
        format: 'jsonv2',
        addressdetails: '1',
        limit: '5',
        q: query,
      });
      const res = await fetchImpl(`https://nominatim.openstreetmap.org/search?${params}`, {
        headers: NOMINATIM_HEADERS,
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) {
          setCached(cacheKey, data);
          return data;
        }
      }
    } catch {}

    try {
      const params = new URLSearchParams({
        q: query,
        limit: '5',
        lang: 'en',
      });
      const res = await fetchImpl(`https://photon.komoot.io/api/?${params}`, {
        headers: { 'Accept-Language': 'en' },
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const payload = await res.json();
        const features = Array.isArray(payload?.features) ? payload.features : [];
        const normalized = features.map(normalizePhotonFeature).filter(Boolean);
        setCached(cacheKey, normalized);
        return normalized;
      }
    } catch {}

    return [];
  }

  async function reverse(rawLat, rawLon) {
    const latitude = Number(rawLat);
    const longitude = Number(rawLon);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      throw new AppError(400, 'Enter valid latitude and longitude coordinates.', 'INVALID_COORDINATES');
    }

    const cacheKey = `reverse:${latitude.toFixed(4)},${longitude.toFixed(4)}`;
    const cached = getCached(cacheKey);
    if (cached) return cached;

    try {
      const params = new URLSearchParams({
        format: 'jsonv2',
        addressdetails: '1',
        zoom: '18',
        lat: String(latitude),
        lon: String(longitude),
      });
      const res = await fetchImpl(`https://nominatim.openstreetmap.org/reverse?${params}`, {
        headers: NOMINATIM_HEADERS,
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        const data = await res.json();
        const addressText = formatAddressParts(data.address) || data.display_name;
        if (addressText) {
          const result = {
            address: addressText,
            display_name: data.display_name || addressText,
            rawAddress: data.address || {},
            latitude,
            longitude,
          };
          setCached(cacheKey, result);
          return result;
        }
      }
    } catch {}

    try {
      const res = await fetchImpl(
        `https://photon.komoot.io/reverse?lat=${encodeURIComponent(latitude)}&lon=${encodeURIComponent(longitude)}`,
        {
          headers: { 'Accept-Language': 'en' },
          signal: AbortSignal.timeout(8000),
        }
      );
      if (res.ok) {
        const payload = await res.json();
        const first = Array.isArray(payload?.features) ? normalizePhotonFeature(payload.features[0], 0) : null;
        if (first) {
          const result = {
            address: first.display_name,
            display_name: first.display_name,
            rawAddress: first.address,
            latitude,
            longitude,
          };
          setCached(cacheKey, result);
          return result;
        }
      }
    } catch {}

    return {
      address: `Location (${latitude.toFixed(4)}, ${longitude.toFixed(4)})`,
      display_name: `Location (${latitude.toFixed(4)}, ${longitude.toFixed(4)})`,
      rawAddress: {},
      latitude,
      longitude,
    };
  }

  return { search, reverse };
}

module.exports = {
  ...createLocationService(),
  createLocationService,
};
