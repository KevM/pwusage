import { describe, expect, it, vi } from 'vitest';
import { searchLocations } from './location-search';

describe('location-search', () => {
  it('returns empty array for short queries without calling fetch', async () => {
    const fetchMock = vi.fn();
    expect(await searchLocations('a', fetchMock)).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rounds coordinates to 2 decimals and formats labels', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            {
              id: 123,
              name: 'Portland',
              admin1: 'Oregon',
              country: 'United States',
              country_code: 'us',
              latitude: 45.523064,
              longitude: -122.676483,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const results = await searchLocations('Portland', fetchMock);
    expect(results).toEqual([
      {
        id: '123',
        label: 'Portland, Oregon, United States',
        region: 'Oregon',
        country: 'United States',
        countryCode: 'US',
        latitude: 45.52,
        longitude: -122.68,
      },
    ]);
  });

  it('falls back to the ZIP lookup when the geocoder omits results', async () => {
    const fetchMock = vi.fn()
      // Open-Meteo omits empty fields: a no-match body has no `results` at all.
      .mockResolvedValueOnce(new Response(JSON.stringify({ generationtime_ms: 0.4 }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            country: 'United States',
            'country abbreviation': 'US',
            places: [{ 'place name': 'Beverly Hills', state: 'California', latitude: '34.0901', longitude: '-118.4065' }],
          }),
          { status: 200 },
        ),
      );

    const results = await searchLocations('90210', fetchMock);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ latitude: 34.09, longitude: -118.41, region: 'California' });
  });

  it('rejects oversized responses', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response('x', { status: 200, headers: { 'Content-Length': String(300 * 1024) } }),
    );
    await expect(searchLocations('Portland', fetchMock)).rejects.toThrow('exceeded size limit');
  });
});
