import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  verifySiteAccess: vi.fn(),
  isCrossOriginRequest: vi.fn(),
  getSite: vi.fn(),
  setLocation: vi.fn(),
  clearLocation: vi.fn(),
  reactivateForLocationChange: vi.fn(),
  getBySiteId: vi.fn(),
  getUserHistoryRetryAfter: vi.fn(),
  getStoredHistorySummary: vi.fn(),
  setSiteRateCountry: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({
  getCurrentUser: mocks.getCurrentUser,
  verifySiteAccess: mocks.verifySiteAccess,
}));
vi.mock('@/lib/request-security', () => ({
  isCrossOriginRequest: mocks.isCrossOriginRequest,
}));
vi.mock('@/lib/observability', () => ({
  observeRoute: (_name: string, fn: (req: NextRequest, ctx: unknown) => Promise<Response>) => fn,
  setLogContext: vi.fn(),
}));
vi.mock('@/lib/site-repo', () => ({
  SiteRepo: class {
    getSite = mocks.getSite;
  },
}));
vi.mock('@/lib/solar-layout-repo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/solar-layout-repo')>();
  return {
    ...actual,
    SolarLayoutRepo: class {
      setLocation = mocks.setLocation;
      clearLocation = mocks.clearLocation;
    },
  };
});
vi.mock('@/lib/history-onboarding-repo', () => ({
  HistoryOnboardingRepo: class {
    reactivateForLocationChange = mocks.reactivateForLocationChange;
    getBySiteId = mocks.getBySiteId;
    getUserHistoryRetryAfter = mocks.getUserHistoryRetryAfter;
    getStoredHistorySummary = mocks.getStoredHistorySummary;
  },
}));
vi.mock('@/lib/tariff-timeline-repo', () => ({
  TariffTimelineRepo: class {
    setSiteRateCountry = mocks.setSiteRateCountry;
  },
}));

import { DELETE, PUT } from './route';

const ctx = { params: Promise.resolve({ id: 's1' }) };

const pendingLayout = () => ({
  siteId: 's1',
  latitude: 45.52,
  longitude: -122.68,
  locationSource: 'searched',
  locationSetAt: new Date(),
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
  updatedAt: new Date(),
});

describe('/api/site/[id]/solar-layout/location', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isCrossOriginRequest.mockReturnValue(false);
    mocks.getCurrentUser.mockResolvedValue({ id: 'u1' });
    mocks.verifySiteAccess.mockResolvedValue(true);
    mocks.getSite.mockResolvedValue({ id: 's1', user_id: 'u1', timezone: 'UTC' });
    mocks.setLocation.mockResolvedValue(pendingLayout());
    mocks.clearLocation.mockResolvedValue(null);
    mocks.reactivateForLocationChange.mockResolvedValue(false);
    mocks.getBySiteId.mockResolvedValue(null);
    mocks.getUserHistoryRetryAfter.mockResolvedValue(null);
    mocks.getStoredHistorySummary.mockResolvedValue(null);
  });

  it('rejects non-JSON Content-Type on PUT', async () => {
    const req = new NextRequest('http://localhost/api/site/s1/solar-layout/location', {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain' },
      body: '{}',
    });
    const res = await PUT(req, { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(415);
  });

  it('rounds coordinates to 2 decimals and updates rate_country with solar_location source', async () => {
    const req = new NextRequest('http://localhost/api/site/s1/solar-layout/location', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        latitude: 45.523064,
        longitude: -122.676483,
        source: 'searched',
        countryCode: 'US',
      }),
    });
    const res = await PUT(req, { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(200);
    expect(mocks.setLocation).toHaveBeenCalledWith('s1', {
      latitude: 45.52,
      longitude: -122.68,
      source: 'searched',
    });
    expect(mocks.reactivateForLocationChange).toHaveBeenCalledWith('s1', { layoutCleared: true });
    expect(mocks.setSiteRateCountry).toHaveBeenCalledWith('s1', 'u1', {
      countryCode: 'US',
      source: 'solar_location',
    });
  });

  it('does not restart a finished layout when the saved location kept the detected layout', async () => {
    mocks.setLocation.mockResolvedValueOnce({
      ...pendingLayout(),
      result: { status: 'detected', confidence: 'high', planes: [{ dcKwp: 7.2, tiltDegrees: 25, azimuthDegrees: 180 }] },
      status: 'detected',
    });
    const req = new NextRequest('http://localhost/api/site/s1/solar-layout/location', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ latitude: 45.52, longitude: -122.68, source: 'searched' }),
    });
    const res = await PUT(req, { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(200);
    expect(mocks.reactivateForLocationChange).toHaveBeenCalledWith('s1', { layoutCleared: false });
  });

  it('clears location on DELETE', async () => {
    const req = new NextRequest('http://localhost/api/site/s1/solar-layout/location', {
      method: 'DELETE',
    });
    const res = await DELETE(req, { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(200);
    expect(mocks.clearLocation).toHaveBeenCalledWith('s1');
  });

  it('sends an ETag on PUT and DELETE responses', async () => {
    const put = await PUT(
      new NextRequest('http://localhost/api/site/s1/solar-layout/location', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ latitude: 45.52, longitude: -122.68, source: 'searched' }),
      }),
      ctx,
    );
    expect(put.headers.get('ETag')).toMatch(/^W\/"[0-9a-f]{32}"$/);

    const del = await DELETE(new NextRequest('http://localhost/api/site/s1/solar-layout/location', { method: 'DELETE' }), ctx);
    expect(del.headers.get('ETag')).toMatch(/^W\/"[0-9a-f]{32}"$/);
  });

  describe('iOS request shape (real cross-origin check)', () => {
    beforeEach(async () => {
      const actual = await vi.importActual<typeof import('@/lib/request-security')>('@/lib/request-security');
      mocks.isCrossOriginRequest.mockImplementation(actual.isCrossOriginRequest);
    });

    it('accepts PUT with a JSON body and no Origin header', async () => {
      const res = await PUT(
        new NextRequest('http://localhost/api/site/s1/solar-layout/location', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ latitude: 45.52, longitude: -122.68, source: 'device' }),
        }),
        ctx,
      );
      expect(res.status).not.toBe(403);
      expect(res.status).toBe(200);
    });

    it('accepts DELETE with no Origin header', async () => {
      const res = await DELETE(new NextRequest('http://localhost/api/site/s1/solar-layout/location', { method: 'DELETE' }), ctx);
      expect(res.status).toBe(200);
    });

    it('still rejects a cross-origin PUT', async () => {
      const res = await PUT(
        new NextRequest('http://localhost/api/site/s1/solar-layout/location', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
          body: '{}',
        }),
        ctx,
      );
      expect(res.status).toBe(403);
    });
  });
});
