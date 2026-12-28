const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createLocationService } = require('../src/services/locationService');

test('location search caches Nominatim results and validates short queries', async () => {
  let fetchCalls = 0;
  const service = createLocationService({
    fetchImpl: async () => {
      fetchCalls += 1;
      return {
        ok: true,
        json: async () => ([
          {
            place_id: 1,
            lat: '17.4486',
            lon: '78.3916',
            display_name: 'Madhapur, Hyderabad, Telangana, India',
            address: { suburb: 'Madhapur', city: 'Hyderabad', state: 'Telangana' },
          },
        ]),
      };
    },
  });

  await assert.rejects(() => service.search('a'), { code: 'INVALID_LOCATION_QUERY' });

  const first = await service.search('Madhapur');
  const second = await service.search('madhapur');
  assert.equal(first.length, 1);
  assert.equal(first[0].lat, '17.4486');
  assert.equal(second[0].lon, '78.3916');
  assert.equal(fetchCalls, 1);
});

test('location search falls back to Photon when Nominatim fails', async () => {
  const service = createLocationService({
    fetchImpl: async (url) => {
      if (url.includes('nominatim')) {
        return { ok: false, status: 429 };
      }
      return {
        ok: true,
        json: async () => ({
          features: [
            {
              geometry: { coordinates: [78.3916, 17.4486] },
              properties: { osm_id: 42, name: 'Madhapur', city: 'Hyderabad', state: 'Telangana', country: 'India' },
            },
          ],
        }),
      };
    },
  });

  const results = await service.search('Madhapur');
  assert.equal(results.length, 1);
  assert.equal(results[0].name, 'Madhapur');
  assert.equal(results[0].lat, '17.4486');
  assert.equal(results[0].lon, '78.3916');
});

test('location reverse validates coordinates and formats address', async () => {
  const service = createLocationService({
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        display_name: 'Kukatpally, Hyderabad, Telangana',
        address: { suburb: 'Kukatpally', city: 'Hyderabad', state: 'Telangana' },
      }),
    }),
  });

  await assert.rejects(() => service.reverse(95, 78), { code: 'INVALID_COORDINATES' });
  const result = await service.reverse(17.493, 78.405);
  assert.match(result.address, /Kukatpally/);
  assert.equal(result.latitude, 17.493);
});
