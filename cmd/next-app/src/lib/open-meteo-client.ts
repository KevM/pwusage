import { addDaysInSiteTimezone, getSiteMidnight } from './date-utils';
import type { OpenMeteoWeatherDTO, SolarHomeLocationDTO } from './solar-forecast-wasm';

export const OPEN_METEO_FREE_HOST = 'api.open-meteo.com';
export const OPEN_METEO_COMMERCIAL_HOST = 'customer-api.open-meteo.com';
export const OPEN_METEO_DEFAULT_TIMEOUT_MS = 15_000;
export const OPEN_METEO_MIN_TIMEOUT_MS = 1_000;
export const OPEN_METEO_MAX_TIMEOUT_MS = 30_000;
export const OPEN_METEO_MAX_BODY_BYTES = 1_000_000;
export const OPEN_METEO_DEFAULT_DEFERRAL_MS = 3_600_000;

export type OpenMeteoErrorCategory =
  | 'transient'
  | 'deferred'
  | 'access'
  | 'configuration'
  | 'invalidResponse';

export class OpenMeteoClientError extends Error {
  readonly category: OpenMeteoErrorCategory;
  readonly status?: number;
  readonly deferredUntil?: Date;

  constructor(
    category: OpenMeteoErrorCategory,
    message: string,
    options?: { status?: number; deferredUntil?: Date; cause?: unknown },
  ) {
    super(message, options?.cause ? { cause: options.cause } : undefined);
    this.name = 'OpenMeteoClientError';
    this.category = category;
    this.status = options?.status;
    this.deferredUntil = options?.deferredUntil;
  }
}

export interface OpenMeteoClientOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  apiKey?: string | null;
  now?: () => Date;
}

function clampTimeout(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) {
    return OPEN_METEO_DEFAULT_TIMEOUT_MS;
  }
  return Math.min(Math.max(timeoutMs, OPEN_METEO_MIN_TIMEOUT_MS), OPEN_METEO_MAX_TIMEOUT_MS);
}

export function formatOpenMeteoCoord(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  const fixed = normalized.toFixed(2);
  return fixed === '-0.00' ? '0.00' : fixed;
}

export function isValidLocation(location: SolarHomeLocationDTO): boolean {
  return (
    typeof location.latitude === 'number' &&
    typeof location.longitude === 'number' &&
    Number.isFinite(location.latitude) &&
    Number.isFinite(location.longitude) &&
    location.latitude >= -90 &&
    location.latitude <= 90 &&
    location.longitude >= -180 &&
    location.longitude <= 180
  );
}

/**
 * The site-local span a forecast fetch must cover: yesterday's local midnight (elapsed weather for
 * the balance projection) through local midnight three days out. `buildOpenMeteoForecastUrl`
 * requests whole UTC days, so its day counts must cover this window whatever the UTC date is.
 */
export function openMeteoForecastWindow(now: Date, timeZone: string): { start: Date; end: Date } {
  const todayMidnight = getSiteMidnight(now, timeZone);
  return {
    start: addDaysInSiteTimezone(todayMidnight, -1, timeZone),
    end: addDaysInSiteTimezone(todayMidnight, 3, timeZone),
  };
}

export function buildOpenMeteoForecastUrl(
  location: SolarHomeLocationDTO,
  apiKey?: string | null,
): { url: URL; expectedHost: string } {
  if (!isValidLocation(location)) {
    throw new OpenMeteoClientError('invalidResponse', 'Invalid Open-Meteo coordinates.');
  }
  const trimmedKey = apiKey?.trim() || null;
  const expectedHost = trimmedKey ? OPEN_METEO_COMMERCIAL_HOST : OPEN_METEO_FREE_HOST;
  const url = new URL(`https://${expectedHost}/v1/forecast`);
  url.searchParams.set('latitude', formatOpenMeteoCoord(location.latitude));
  url.searchParams.set('longitude', formatOpenMeteoCoord(location.longitude));
  url.searchParams.set('hourly', 'shortwave_radiation,direct_normal_irradiance,diffuse_radiation');
  url.searchParams.set('timezone', 'GMT');
  url.searchParams.set('timeformat', 'unixtime');
  // Whole UTC days; one spare each side covers openMeteoForecastWindow in any site time zone.
  url.searchParams.set('past_days', '2');
  url.searchParams.set('forecast_days', '4');
  if (trimmedKey) {
    url.searchParams.set('apikey', trimmedKey);
  }
  return { url, expectedHost };
}

export function parseRetryAfter(headerValue: string | null, now: Date): Date {
  const nowMs = now.getTime();
  if (!headerValue) {
    return new Date(nowMs + OPEN_METEO_DEFAULT_DEFERRAL_MS);
  }
  const trimmed = headerValue.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return new Date(nowMs + Math.max(seconds, 1) * 1000);
    }
  }
  const parsedMs = Date.parse(trimmed);
  if (Number.isFinite(parsedMs)) {
    return new Date(Math.max(parsedMs, nowMs + 1000));
  }
  return new Date(nowMs + OPEN_METEO_DEFAULT_DEFERRAL_MS);
}

async function readBoundedBodyText(response: Response): Promise<string> {
  if (!response.body) {
    const buf = await response.arrayBuffer();
    if (buf.byteLength > OPEN_METEO_MAX_BODY_BYTES) {
      throw new OpenMeteoClientError('invalidResponse', 'Open-Meteo response exceeded 1 MB limit.');
    }
    return new TextDecoder().decode(buf);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        totalBytes += value.byteLength;
        if (totalBytes > OPEN_METEO_MAX_BODY_BYTES) {
          await reader.cancel().catch(() => undefined);
          throw new OpenMeteoClientError('invalidResponse', 'Open-Meteo response exceeded 1 MB limit.');
        }
        chunks.push(value);
      }
    }
  } catch (error) {
    if (error instanceof OpenMeteoClientError) throw error;
    throw new OpenMeteoClientError('transient', 'Failed reading Open-Meteo response stream.', { cause: error });
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

function validateWeatherDto(parsed: unknown): OpenMeteoWeatherDTO {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OpenMeteoClientError('invalidResponse', 'Open-Meteo JSON root must be an object.');
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.utc_offset_seconds !== 'number' || !Number.isFinite(obj.utc_offset_seconds)) {
    throw new OpenMeteoClientError('invalidResponse', 'Open-Meteo response missing utc_offset_seconds.');
  }
  if (!obj.hourly_units || typeof obj.hourly_units !== 'object' || Array.isArray(obj.hourly_units)) {
    throw new OpenMeteoClientError('invalidResponse', 'Open-Meteo response missing hourly_units.');
  }
  if (!obj.hourly || typeof obj.hourly !== 'object' || Array.isArray(obj.hourly)) {
    throw new OpenMeteoClientError('invalidResponse', 'Open-Meteo response missing hourly.');
  }
  const hourly = obj.hourly as Record<string, unknown>;
  if (
    !Array.isArray(hourly.time) ||
    !Array.isArray(hourly.shortwave_radiation) ||
    !Array.isArray(hourly.direct_normal_irradiance) ||
    !Array.isArray(hourly.diffuse_radiation)
  ) {
    throw new OpenMeteoClientError('invalidResponse', 'Open-Meteo hourly arrays missing.');
  }
  return parsed as OpenMeteoWeatherDTO;
}

export class OpenMeteoClient {
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly apiKey: string | null;
  private readonly now: () => Date;

  constructor(options: OpenMeteoClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = clampTimeout(options.timeoutMs);
    this.apiKey =
      options.apiKey !== undefined ? (options.apiKey?.trim() || null) : (process.env.OPEN_METEO_API_KEY?.trim() || null);
    this.now = options.now ?? (() => new Date());
  }

  async forecast(location: SolarHomeLocationDTO, signal?: AbortSignal): Promise<OpenMeteoWeatherDTO> {
    const { url, expectedHost } = buildOpenMeteoForecastUrl(location, this.apiKey);
    const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    let response: Response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method: 'GET',
        headers: { Accept: 'application/json' },
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal: combinedSignal,
      });
    } catch (error) {
      if (error instanceof TypeError && /redirect/i.test(error.message)) {
        throw new OpenMeteoClientError('invalidResponse', 'Open-Meteo redirect rejected.', { cause: error });
      }
      throw new OpenMeteoClientError('transient', 'Open-Meteo request failed.', { cause: error });
    }

    if (response.redirected) {
      throw new OpenMeteoClientError('invalidResponse', 'Open-Meteo redirect rejected.');
    }

    if (response.url) {
      let parsedResponseUrl: URL;
      try {
        parsedResponseUrl = new URL(response.url);
      } catch {
        throw new OpenMeteoClientError('invalidResponse', 'Open-Meteo returned invalid response URL.');
      }
      if (parsedResponseUrl.protocol !== 'https:' || parsedResponseUrl.hostname !== expectedHost) {
        throw new OpenMeteoClientError('invalidResponse', 'Open-Meteo response host or protocol mismatch.');
      }
    }

    if (response.status === 429) {
      const deferredUntil = parseRetryAfter(response.headers.get('retry-after'), this.now());
      throw new OpenMeteoClientError('deferred', 'Open-Meteo rate limited (429).', {
        status: 429,
        deferredUntil,
      });
    }

    if (response.status === 401 || response.status === 403) {
      throw new OpenMeteoClientError('access', `Open-Meteo access rejected (${response.status}).`, {
        status: response.status,
      });
    }

    if (response.status >= 400 && response.status < 500) {
      throw new OpenMeteoClientError('configuration', `Open-Meteo configuration error (${response.status}).`, {
        status: response.status,
      });
    }

    if (response.status < 200 || response.status >= 300) {
      throw new OpenMeteoClientError('transient', `Open-Meteo upstream error (${response.status}).`, {
        status: response.status,
      });
    }

    const bodyText = await readBoundedBodyText(response);
    let parsed: unknown;
    try {
      parsed = JSON.parse(bodyText);
    } catch (error) {
      throw new OpenMeteoClientError('invalidResponse', 'Open-Meteo returned invalid JSON.', { cause: error });
    }

    return validateWeatherDto(parsed);
  }
}
