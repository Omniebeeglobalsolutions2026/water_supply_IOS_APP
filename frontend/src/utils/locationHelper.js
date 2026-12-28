import { Platform } from 'react-native';
import * as Location from 'expo-location';

const API_BASE_URL = process.env.EXPO_PUBLIC_API_URL || 'https://water-supply-backend-1ean.onrender.com/api';

const NOMINATIM_HEADERS = Platform.OS === 'web'
  ? { 'Accept-Language': 'en' }
  : {
      'Accept-Language': 'en',
      'User-Agent': 'BHAGIRA-WaterApp/1.0 (contact: support@bhagira.com)',
    };

export function formatAddress(address = {}) {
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
  const formatted = [props.name, formatAddress(address)].filter(Boolean);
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

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function getWebPosition(options) {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
  });
}

export async function getCurrentDeviceCoordinates() {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      throw new Error(
        'Browser GPS requires http://localhost:8081 or HTTPS. Open via localhost or search your address manually.'
      );
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      throw new Error('Location is not supported by this browser. Please search your delivery address manually.');
    }

    try {
      const pos = await getWebPosition({
        enableHighAccuracy: false,
        timeout: 8000,
        maximumAge: 60000,
      });
      return {
        latitude: pos.coords.latitude,
        longitude: pos.coords.longitude,
        accuracy: pos.coords.accuracy ?? null,
      };
    } catch (firstErr) {
      if (firstErr?.code === 1) {
        throw new Error(
          'Location permission is blocked in your browser. Allow Location in the address bar or search your address manually.'
        );
      }
      try {
        const fallbackPos = await getWebPosition({
          enableHighAccuracy: false,
          timeout: 10000,
          maximumAge: Infinity,
        });
        return {
          latitude: fallbackPos.coords.latitude,
          longitude: fallbackPos.coords.longitude,
          accuracy: fallbackPos.coords.accuracy ?? null,
        };
      } catch (secondErr) {
        if (secondErr?.code === 1) {
          throw new Error(
            'Location permission is blocked in your browser. Allow Location in the address bar or search your address manually.'
          );
        }
        throw new Error('Unable to detect device location from browser. Please search and select your address manually.');
      }
    }
  }

  const permission = await Location.requestForegroundPermissionsAsync();
  if (!permission.granted) {
    throw new Error(
      'Location permission is required to detect nearby water tankers. Please allow Location permission for BHAGIRA or search your address manually.'
    );
  }

  try {
    const servicesEnabled = await Location.hasServicesEnabledAsync();
    if (!servicesEnabled) {
      await Location.enableNetworkProviderAsync();
    }
  } catch {}

  try {
    const lastKnown = await Location.getLastKnownPositionAsync({ maxAge: 180000 });
    if (lastKnown?.coords && Number.isFinite(lastKnown.coords.latitude)) {
      return {
        latitude: lastKnown.coords.latitude,
        longitude: lastKnown.coords.longitude,
        accuracy: lastKnown.coords.accuracy ?? null,
        isCached: true,
      };
    }
  } catch {}

  try {
    const balanced = await withTimeout(
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      9000,
      'GPS request timed out.'
    );
    if (balanced?.coords && Number.isFinite(balanced.coords.latitude)) {
      return {
        latitude: balanced.coords.latitude,
        longitude: balanced.coords.longitude,
        accuracy: balanced.coords.accuracy ?? null,
      };
    }
  } catch {}

  try {
    const lowAcc = await withTimeout(
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Low }),
      7000,
      'Unable to get GPS location.'
    );
    if (lowAcc?.coords && Number.isFinite(lowAcc.coords.latitude)) {
      return {
        latitude: lowAcc.coords.latitude,
        longitude: lowAcc.coords.longitude,
        accuracy: lowAcc.coords.accuracy ?? null,
      };
    }
  } catch {}

  throw new Error('Unable to detect GPS location. Turn on device Location/GPS or search your address manually.');
}

export async function reverseGeocodeCoords(latitude, longitude) {
  if (Platform.OS !== 'web') {
    try {
      const nativeResults = await Location.reverseGeocodeAsync({ latitude, longitude });
      if (Array.isArray(nativeResults) && nativeResults.length > 0) {
        const item = nativeResults[0];
        const addressParts = [
          item.name && item.name !== item.street ? item.name : null,
          item.street,
          item.subregion || item.district || item.city,
          item.city && item.city !== (item.subregion || item.district) ? item.city : null,
          item.region,
          item.postalCode,
        ].filter(Boolean);
        const built = [...new Set(addressParts)].join(', ');
        if (built && built.length > 3) {
          return built;
        }
      }
    } catch {}
  }

  // Primary: Backend proxy (CORS-safe on Web, rate-limit cached, Nominatim + Photon fallback)
  try {
    const response = await fetch(
      `${API_BASE_URL}/location/reverse?latitude=${encodeURIComponent(latitude)}&longitude=${encodeURIComponent(longitude)}`
    );
    if (response.ok) {
      const data = await response.json();
      const resolved = data?.address || data?.display_name;
      if (resolved) return resolved;
    }
  } catch {}

  // Secondary fallback: Photon reverse (CORS enabled)
  try {
    const res = await fetch(
      `https://photon.komoot.io/reverse?lat=${encodeURIComponent(latitude)}&lon=${encodeURIComponent(longitude)}`
    );
    if (res.ok) {
      const payload = await res.json();
      const first = Array.isArray(payload?.features) ? normalizePhotonFeature(payload.features[0], 0) : null;
      if (first?.display_name) return first.display_name;
    }
  } catch {}

  // Tertiary fallback: Direct Nominatim
  try {
    const response = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${encodeURIComponent(latitude)}&lon=${encodeURIComponent(longitude)}`,
      { headers: NOMINATIM_HEADERS }
    );
    if (response.ok) {
      const result = await response.json();
      const formatted = formatAddress(result.address) || result.display_name;
      if (formatted) return formatted;
    }
  } catch {}

  return `Location (${latitude.toFixed(4)}, ${longitude.toFixed(4)})`;
}

export async function searchAddresses(query) {
  // Primary: Backend proxy (CORS-safe on Web, cached, Nominatim + Photon fallback)
  try {
    const response = await fetch(`${API_BASE_URL}/location/search?q=${encodeURIComponent(query)}`);
    if (response.ok) {
      const payload = await response.json();
      if (Array.isArray(payload?.results)) {
        return payload.results;
      }
    }
  } catch {}

  // Fallback 1: Photon API (supports CORS cleanly on Web)
  try {
    const params = new URLSearchParams({
      q: query,
      limit: '5',
      lang: 'en',
    });
    const photonRes = await fetch(`https://photon.komoot.io/api/?${params}`);
    if (photonRes.ok) {
      const payload = await photonRes.json();
      const features = Array.isArray(payload?.features) ? payload.features : [];
      return features.map(normalizePhotonFeature).filter(Boolean);
    }
  } catch {}

  // Fallback 2: Direct Nominatim (mainly for native)
  const params = new URLSearchParams({
    format: 'jsonv2',
    addressdetails: '1',
    limit: '5',
    q: query,
  });
  const response = await fetch(`https://nominatim.openstreetmap.org/search?${params}`, {
    headers: NOMINATIM_HEADERS,
  });
  if (!response.ok) {
    throw new Error(`Address lookup failed with status ${response.status}.`);
  }
  const results = await response.json();
  return Array.isArray(results) ? results : [];
}

export async function geocodeAddressText(query) {
  const results = await searchAddresses(query);
  if (results.length > 0 && results[0].lat && results[0].lon) {
    return {
      latitude: Number(results[0].lat),
      longitude: Number(results[0].lon),
      address: formatAddress(results[0].address) || results[0].display_name || query,
    };
  }
  return null;
}
