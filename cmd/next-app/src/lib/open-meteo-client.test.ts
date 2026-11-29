import { describe, expect, it, vi } from 'vitest';
import {
  buildOpenMeteoForecastUrl,
  formatOpenMeteoCoord,
  OPEN_METEO_COMMERCIAL_HOST,
  OPEN_METEO_DEFAULT_TIMEOUT_MS,
  OPEN_METEO_FREE_HOST,
  OPEN_METEO_MAX_BODY_BYTES,
  OpenMeteoClient,
  OpenMeteoClientError,
} from './open-meteo-client';

function validWeatherPayload() {
  return {
    utc_offset_seconds: 0,
    hourly_units: {
      time: 'unixtime',
      shortwave_radiation: 'W/m²',
      direct_normal_irradiance: 'W/m²',
      diffuse_radiation: 'W/m²',
    },
    hourly: {
      time: [1700000000, 1700003600],
      shortwave_radiation: [100, 200],
      direct_normal_irradiance: [150, 250],
      diffuse_radiation: [50, 75],
    },
  };
}

describe('open-meteo-client', () => {
  it('builds exact query params with 2-decimal rounding and -0.00 normalization', () => {
    expect(formatOpenMeteoCoord(-0.001)).toBe('0.00');
    expect(formatOpenMeteoCoord(30.2672)).toBe('30.27');

    const { url, expectedHost } = buildOpenMeteoForecastUrl({
      latitude: -0.001,
      longitude: -97.7431,
    });
    expect(expectedHost).toBe(OPEN_METEO_FREE_HOST);
    expect(url.origin).toBe(`https://${OPEN_METEO_FREE_HOST}`);
    expect(url.pathname).toBe('/v1/forecast');
    expect(url.searchParams.get('latitude')).toBe('0.00');
    expect(url.searchParams.get('longitude')).toBe('-97.74');
    expect(url.searchParams.get('hourly')).toBe(
      'shortwave_radiation,direct_normal_irradiance,diffuse_radiation',
    );
    expect(url.searchParams.get('timezone')).toBe('GMT');
    expect(url.searchParams.get('timeformat')).toBe('unixtime');
    expect(url.searchParams.get('past_days')).toBe('2');
    expect(url.searchParams.get('forecast_days')).toBe('4');
    expect(url.searchParams.get('apikey')).toBeNull();
  });

  it('uses commercial host and appends apikey when OPEN_METEO_API_KEY is set', () => {
    const { url, expectedHost } = buildOpenMeteoForecastUrl(
      { latitude: 30.27, longitude: -97.74 },
      'secret-om-key',
    );
    expect(expectedHost).toBe(OPEN_METEO_COMMERCIAL_HOST);
    expect(url.origin).toBe(`https://${OPEN_METEO_COMMERCIAL_HOST}`);
    expect(url.searchParams.get('apikey')).toBe('secret-om-key');
  });

  it('rejects out-of-range or non-finite coordinates before calling fetch', async () => {
    const fetchMock = vi.fn();
    const client = new OpenMeteoClient({ fetchImpl: fetchMock });

    await expect(client.forecast({ latitude: 91, longitude: 0 })).rejects.toMatchObject({
      category: 'invalidResponse',
    });
    await expect(client.forecast({ latitude: 0, longitude: Number.NaN })).rejects.toMatchObject({
      category: 'invalidResponse',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('clamps timeout (1s..30s, default 15s) and configures redirect: error, credentials: omit, cache: no-store', async () => {
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify(validWeatherPayload()), { status: 200 })),
    );

    const defaultClient = new OpenMeteoClient({ fetchImpl: fetchMock });
    await defaultClient.forecast({ latitude: 30.27, longitude: -97.74 });
    expect(timeoutSpy).toHaveBeenCalledWith(OPEN_METEO_DEFAULT_TIMEOUT_MS);
    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        headers: { Accept: 'application/json' },
      }),
    );

    timeoutSpy.mockClear();
    const clampedLow = new OpenMeteoClient({ fetchImpl: fetchMock, timeoutMs: 50 });
    await clampedLow.forecast({ latitude: 30.27, longitude: -97.74 });
    expect(timeoutSpy).toHaveBeenCalledWith(1_000);

    timeoutSpy.mockClear();
    const clampedHigh = new OpenMeteoClient({ fetchImpl: fetchMock, timeoutMs: 120_000 });
    await clampedHigh.forecast({ latitude: 30.27, longitude: -97.74 });
    expect(timeoutSpy).toHaveBeenCalledWith(30_000);

    timeoutSpy.mockRestore();
  });

  it('rejects redirects and HTTPS/host mismatches as invalidResponse', async () => {
    const redirectClient = new OpenMeteoClient({
      fetchImpl: vi.fn().mockRejectedValue(new TypeError('redirect mode is set to error')),
    });
    await expect(redirectClient.forecast({ latitude: 30.27, longitude: -97.74 })).rejects.toMatchObject({
      category: 'invalidResponse',
    });

    const badHostResp = new Response(JSON.stringify(validWeatherPayload()), { status: 200 });
    Object.defineProperty(badHostResp, 'url', { value: 'https://evil.example.com/v1/forecast' });
    const badHostClient = new OpenMeteoClient({ fetchImpl: vi.fn().mockResolvedValue(badHostResp) });
    await expect(badHostClient.forecast({ latitude: 30.27, longitude: -97.74 })).rejects.toMatchObject({
      category: 'invalidResponse',
    });

    const httpResp = new Response(JSON.stringify(validWeatherPayload()), { status: 200 });
    Object.defineProperty(httpResp, 'url', { value: `http://${OPEN_METEO_FREE_HOST}/v1/forecast` });
    const httpClient = new OpenMeteoClient({ fetchImpl: vi.fn().mockResolvedValue(httpResp) });
    await expect(httpClient.forecast({ latitude: 30.27, longitude: -97.74 })).rejects.toMatchObject({
      category: 'invalidResponse',
    });
  });

  it('enforces the 1 MB streaming body cap', async () => {
    const oversized = new Uint8Array(OPEN_METEO_MAX_BODY_BYTES + 1).fill(0x20);
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(oversized);
        controller.close();
      },
    });
    const client = new OpenMeteoClient({
      fetchImpl: vi.fn().mockResolvedValue(new Response(stream, { status: 200 })),
    });
    await expect(client.forecast({ latitude: 30.27, longitude: -97.74 })).rejects.toMatchObject({
      category: 'invalidResponse',
    });
  });

  it('handles 429 Retry-After numeric seconds, HTTP-date, and 1h default', async () => {
    const fixedNow = new Date('2026-11-28T12:00:00.000Z');

    const numericClient = new OpenMeteoClient({
      now: () => fixedNow,
      fetchImpl: vi.fn().mockResolvedValue(
        new Response('rate limited', { status: 429, headers: { 'Retry-After': '120' } }),
      ),
    });
    await expect(numericClient.forecast({ latitude: 30.27, longitude: -97.74 })).rejects.toMatchObject({
      category: 'deferred',
      status: 429,
      deferredUntil: new Date('2026-11-28T12:02:00.000Z'),
    });

    const dateClient = new OpenMeteoClient({
      now: () => fixedNow,
      fetchImpl: vi.fn().mockResolvedValue(
        new Response('rate limited', {
          status: 429,
          headers: { 'Retry-After': 'Sat, 28 Nov 2026 12:30:00 GMT' },
        }),
      ),
    });
    await expect(dateClient.forecast({ latitude: 30.27, longitude: -97.74 })).rejects.toMatchObject({
      category: 'deferred',
      status: 429,
      deferredUntil: new Date('2026-11-28T12:30:00.000Z'),
    });

    const defaultClient = new OpenMeteoClient({
      now: () => fixedNow,
      fetchImpl: vi.fn().mockResolvedValue(new Response('rate limited', { status: 429 })),
    });
    await expect(defaultClient.forecast({ latitude: 30.27, longitude: -97.74 })).rejects.toMatchObject({
      category: 'deferred',
      status: 429,
      deferredUntil: new Date('2026-11-28T13:00:00.000Z'),
    });
  });

  it('maps 401/403 to access, other 4xx to configuration, 5xx/network to transient, and bad JSON to invalidResponse', async () => {
    const mk = (impl: typeof fetch) => new OpenMeteoClient({ fetchImpl: impl });

    await expect(mk(vi.fn().mockResolvedValue(new Response('', { status: 401 }))).forecast({ latitude: 30, longitude: -97 })).rejects.toMatchObject({ category: 'access', status: 401 });
    await expect(mk(vi.fn().mockResolvedValue(new Response('', { status: 403 }))).forecast({ latitude: 30, longitude: -97 })).rejects.toMatchObject({ category: 'access', status: 403 });
    await expect(mk(vi.fn().mockResolvedValue(new Response('', { status: 400 }))).forecast({ latitude: 30, longitude: -97 })).rejects.toMatchObject({ category: 'configuration', status: 400 });
    await expect(mk(vi.fn().mockResolvedValue(new Response('', { status: 503 }))).forecast({ latitude: 30, longitude: -97 })).rejects.toMatchObject({ category: 'transient', status: 503 });
    await expect(mk(vi.fn().mockRejectedValue(new Error('ECONNRESET'))).forecast({ latitude: 30, longitude: -97 })).rejects.toMatchObject({ category: 'transient' });
    await expect(mk(vi.fn().mockResolvedValue(new Response('{not-json', { status: 200 }))).forecast({ latitude: 30, longitude: -97 })).rejects.toMatchObject({ category: 'invalidResponse' });
    await expect(mk(vi.fn().mockResolvedValue(new Response('{"foo":1}', { status: 200 }))).forecast({ latitude: 30, longitude: -97 })).rejects.toBeInstanceOf(OpenMeteoClientError);
  });
});
