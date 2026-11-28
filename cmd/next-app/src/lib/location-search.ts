import { roundCoord } from './solar-layout-repo';

export interface LocationSearchResult {
  id: string;
  label: string;
  region: string | null;
  country: string | null;
  countryCode: string | null;
  latitude: number;
  longitude: number;
}

const GEOCODING_ENDPOINT = 'https://geocoding-api.open-meteo.com/v1/search';
const GEOCODING_HOST = 'geocoding-api.open-meteo.com';
const REQUEST_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_BYTES = 256 * 1024;

interface OpenMeteoGeocodingItem {
  id?: number;
  name?: string;
  latitude?: number;
  longitude?: number;
  country_code?: string;
  country?: string;
  admin1?: string;
}

interface OpenMeteoGeocodingResponse {
  results?: OpenMeteoGeocodingItem[];
}

export async function searchLocations(
  rawQuery: string,
  fetchImpl: typeof fetch = fetch,
): Promise<LocationSearchResult[]> {
  const query = rawQuery.trim();
  if (query.length < 2) {
    return [];
  }
  const boundedQuery = query.slice(0, 100);

  const url = new URL(GEOCODING_ENDPOINT);
  url.searchParams.set('name', boundedQuery);
  url.searchParams.set('count', '5');
  url.searchParams.set('language', 'en');
  url.searchParams.set('format', 'json');

  if (url.protocol !== 'https:' || url.hostname !== GEOCODING_HOST) {
    throw new Error('Invalid geocoding endpoint');
  }

  const response = await fetchImpl(url.toString(), {
    method: 'GET',
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: {
      Accept: 'application/json',
    },
  });

  if (!response.ok) {
    throw new Error(`Geocoding request failed (${response.status})`);
  }

  const contentLength = response.headers.get('content-length');
  if (contentLength !== null) {
    const declaredBytes = Number(contentLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_RESPONSE_BYTES) {
      throw new Error('Geocoding response exceeded size limit');
    }
  }

  const text = await readBoundedText(response, MAX_RESPONSE_BYTES);
  const data = JSON.parse(text) as OpenMeteoGeocodingResponse;
  if (!Array.isArray(data.results)) {
    return [];
  }

  const results: LocationSearchResult[] = [];
  for (const item of data.results) {
    if (
      typeof item.name !== 'string' ||
      typeof item.latitude !== 'number' ||
      typeof item.longitude !== 'number' ||
      !Number.isFinite(item.latitude) ||
      !Number.isFinite(item.longitude)
    ) {
      continue;
    }
    const region = typeof item.admin1 === 'string' && item.admin1.trim() ? item.admin1.trim() : null;
    const country = typeof item.country === 'string' && item.country.trim() ? item.country.trim() : null;
    const countryCode =
      typeof item.country_code === 'string' && /^[A-Za-z]{2}$/.test(item.country_code.trim())
        ? item.country_code.trim().toUpperCase()
        : null;
    const labelParts = [item.name.trim(), region, country].filter((part): part is string => Boolean(part));
    const latitude = roundCoord(item.latitude);
    const longitude = roundCoord(item.longitude);
    results.push({
      id: item.id !== undefined ? String(item.id) : `${latitude},${longitude}`,
      label: labelParts.join(', '),
      region,
      country,
      countryCode,
      latitude,
      longitude,
    });
  }

  return results;
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('Geocoding response exceeded size limit');
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error('Geocoding response exceeded size limit');
      }
      chunks.push(value);
    }
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}
