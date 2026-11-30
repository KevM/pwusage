import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { SiteSolarLayoutRow } from '@/lib/solar-layout-repo';
import { OpenMeteoClient } from '@/lib/open-meteo-client';
import { SolarForecastRepo } from '@/lib/solar-forecast-repo';

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  site: vi.fn(),
  layout: vi.fn(),
  ack: vi.fn(),
  onboarding: vi.fn(),
  retryAfter: vi.fn(),
  stored: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: mocks.access }));
vi.mock('@/lib/observability', () => ({
  observeRoute: (_name: string, handler: () => Promise<Response>) => () => handler(),
  setLogContext: vi.fn(),
}));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSite = mocks.site; } }));
vi.mock('@/lib/solar-layout-repo', () => ({
  SolarLayoutRepo: class { getBySiteId = mocks.layout; acknowledgeReveal = mocks.ack; },
}));
vi.mock('@/lib/history-onboarding-repo', () => ({
  HistoryOnboardingRepo: class {
    getBySiteId = mocks.onboarding;
    getUserHistoryRetryAfter = mocks.retryAfter;
    getStoredHistorySummary = mocks.stored;
  },
}));

import { GET } from './route';

const layoutRow = (over: Partial<SiteSolarLayoutRow> = {}): SiteSolarLayoutRow => ({
  siteId: 'site',
  latitude: 30,
  longitude: -97,
  locationSource: 'manual',
  locationSetAt: new Date('2026-11-01T00:00:00Z'),
  result: null,
  status: 'pending',
  detectedAt: null,
  attemptedAt: null,
  detectorVersion: null,
  resultLatitude: null,
  resultLongitude: null,
  resultLocationSource: null,
  manualLayout: null,
  manualSetAt: null,
  revealOwed: false,
  updatedAt: new Date('2026-11-01T00:00:00Z'),
  ...over,
}) as SiteSolarLayoutRow;

const get = (query = '', headers: Record<string, string> = {}) =>
  GET(new NextRequest(`https://example.test/api/site/site/solar-system${query}`, { headers }), {
    params: Promise.resolve({ id: 'site' }),
  });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-29T15:00:00Z'));
  vi.clearAllMocks();
  mocks.access.mockResolvedValue(true);
  mocks.site.mockResolvedValue({ id: 'site', timezone: 'America/Chicago', user_id: 'u', token_owner_id: null });
  mocks.layout.mockResolvedValue(layoutRow());
  mocks.ack.mockResolvedValue(undefined);
  mocks.onboarding.mockResolvedValue(null);
  mocks.retryAfter.mockResolvedValue(null);
  mocks.stored.mockResolvedValue(null);
});
afterEach(() => vi.useRealTimers());

it('returns an ETag', async () => {
  const res = await get();
  expect(res.status).toBe(200);
  expect(res.headers.get('ETag')).toMatch(/^W\/"[0-9a-f]{32}"$/);
  expect(res.headers.get('Cache-Control')).toBe('private, no-cache');
});

it('reads shared setup on iOS without registering forecast demand', async () => {
  const demand = vi.spyOn(SolarForecastRepo.prototype, 'touchForecastDemand').mockResolvedValue(undefined);
  const budget = vi.spyOn(SolarForecastRepo.prototype, 'reserveOpenMeteoSlot').mockResolvedValue({ granted: false, reason: 'exhausted' });
  const weather = vi.spyOn(OpenMeteoClient.prototype, 'forecast').mockRejectedValue(new Error('Unexpected provider call'));
  try {
    const first = await get('', { cookie: 'site_auth=fixture' });
    expect(first.status).toBe(200);
    const etag = first.headers.get('ETag') as string;
    const second = await get('', { 'if-none-match': etag, cookie: 'site_auth=fixture' });
    expect(second.status).toBe(304);
    expect(demand).not.toHaveBeenCalled();
    expect(budget).not.toHaveBeenCalled();
    expect(weather).not.toHaveBeenCalled();
  } finally {
    demand.mockRestore();
    budget.mockRestore();
    weather.mockRestore();
  }
});

it('304 when If-None-Match matches', async () => {
  const etag = (await get()).headers.get('ETag') as string;
  for (const header of [etag, `"other", ${etag}`, etag.slice(2), '*']) {
    const res = await get('', { 'If-None-Match': header });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe('');
    expect(res.headers.get('ETag')).toBe(etag);
    expect(res.headers.get('Cache-Control')).toBe('private, no-cache');
  }
  expect((await get('', { 'If-None-Match': '"nope"' })).status).toBe(200);
});

it('200 with a new ETag after the location changes', async () => {
  const first = await get();
  mocks.layout.mockResolvedValue(layoutRow({ latitude: 31, updatedAt: new Date('2026-11-29T15:00:00Z') }));
  const res = await get('', { 'If-None-Match': first.headers.get('ETag') as string });
  expect(res.status).toBe(200);
  expect(res.headers.get('ETag')).not.toBe(first.headers.get('ETag'));
});

it('ackReveal changes the ETag', async () => {
  mocks.layout.mockResolvedValue(layoutRow({ revealOwed: true }));
  const before = await get();
  const acked = await get('?ackReveal=1');
  expect(mocks.ack).toHaveBeenCalledWith('site');
  expect(acked.headers.get('ETag')).not.toBe(before.headers.get('ETag'));
  expect((await acked.json()).solarLayout.revealOwed).toBe(false);
});

it('does not acknowledge when no reveal is owed', async () => {
  await get('?ackReveal=1');
  expect(mocks.ack).not.toHaveBeenCalled();
});

it('two reads a minute apart with unchanged rows give the same ETag', async () => {
  const first = await get();
  vi.setSystemTime(new Date('2026-11-29T15:01:00Z'));
  const second = await get();
  expect(second.headers.get('ETag')).toBe(first.headers.get('ETag'));
});

it('keeps errors uncacheable', async () => {
  mocks.access.mockResolvedValue(false);
  const res = await get();
  expect(res.status).toBe(401);
  expect(res.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
  mocks.access.mockResolvedValue(true);
  mocks.site.mockResolvedValue(null);
  expect((await get()).status).toBe(404);
});

it('serves a GET with no Origin header (iOS request shape)', async () => {
  const res = await get('', { Accept: 'application/json' });
  expect(res.status).toBe(200);
  expect(res.headers.get('ETag')).toBeTruthy();
});
