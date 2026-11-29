import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  verifySiteAccess: vi.fn(),
  isCrossOriginRequest: vi.fn(),
  getSite: vi.fn(),
  setManualLayout: vi.fn(),
  getBySiteId: vi.fn(),
  getUserHistoryRetryAfter: vi.fn(),
  getStoredHistorySummary: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: mocks.verifySiteAccess }));
vi.mock('@/lib/request-security', () => ({ isCrossOriginRequest: mocks.isCrossOriginRequest }));
vi.mock('@/lib/observability', () => ({
  observeRoute: (_name: string, fn: (req: NextRequest, ctx: unknown) => Promise<Response>) => fn,
  setLogContext: vi.fn(),
}));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSite = mocks.getSite; } }));
vi.mock('@/lib/solar-layout-repo', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/solar-layout-repo')>();
  return {
    ...actual,
    SolarLayoutRepo: class {
      setManualLayout = mocks.setManualLayout;
    },
  };
});
vi.mock('@/lib/history-onboarding-repo', () => ({
  HistoryOnboardingRepo: class {
    getBySiteId = mocks.getBySiteId;
    getUserHistoryRetryAfter = mocks.getUserHistoryRetryAfter;
    getStoredHistorySummary = mocks.getStoredHistorySummary;
  },
}));

import { DELETE, PUT } from './route';

const ctx = { params: Promise.resolve({ id: 's1' }) };
const validBody = { systems: [{ faces: [{ panelCount: 10, panelWatts: 400 }] }] };

describe('/api/site/[id]/solar-layout/manual', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isCrossOriginRequest.mockReturnValue(false);
    mocks.verifySiteAccess.mockResolvedValue(true);
    mocks.getSite.mockResolvedValue({ id: 's1', user_id: 'u1', timezone: 'UTC' });
    mocks.setManualLayout.mockResolvedValue({
      siteId: 's1',
      latitude: null,
      longitude: null,
      locationSource: null,
      locationSetAt: null,
      result: null,
      status: 'pending',
      detectedAt: null,
      attemptedAt: null,
      detectorVersion: null,
      resultLatitude: null,
      resultLongitude: null,
      resultLocationSource: null,
      manualLayout: null,
      manualSetAt: new Date(),
      revealOwed: false,
      updatedAt: new Date(),
    });
    mocks.getBySiteId.mockResolvedValue(null);
    mocks.getUserHistoryRetryAfter.mockResolvedValue(null);
    mocks.getStoredHistorySummary.mockResolvedValue(null);
  });

  it('rejects invalid manual layout with 400', async () => {
    const req = new NextRequest('http://localhost/api/site/s1/solar-layout/manual', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ systems: [] }),
    });
    const res = await PUT(req, { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(400);
    expect(mocks.setManualLayout).not.toHaveBeenCalled();
  });

  it('saves valid manual layout on PUT and clears on DELETE', async () => {
    const req = new NextRequest('http://localhost/api/site/s1/solar-layout/manual', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systems: [{ label: ' Main ', faces: [{ panelCount: 10, panelWatts: 400, azimuthDegrees: 180, tiltDegrees: 20 }] }],
      }),
    });
    const res = await PUT(req, { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(200);
    expect(mocks.setManualLayout).toHaveBeenCalledWith('s1', {
      systems: [{ label: 'Main', faces: [{ panelCount: 10, panelWatts: 400, azimuthDegrees: 180, tiltDegrees: 20 }] }],
    });

    const delReq = new NextRequest('http://localhost/api/site/s1/solar-layout/manual', { method: 'DELETE' });
    const delRes = await DELETE(delReq, { params: Promise.resolve({ id: 's1' }) });
    expect(delRes.status).toBe(200);
    expect(mocks.setManualLayout).toHaveBeenCalledWith('s1', null);
  });

  it('sends an ETag on PUT and DELETE responses', async () => {
    const put = await PUT(
      new NextRequest('http://localhost/api/site/s1/solar-layout/manual', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(validBody),
      }),
      ctx,
    );
    expect(put.headers.get('ETag')).toMatch(/^W\/"[0-9a-f]{32}"$/);

    const del = await DELETE(new NextRequest('http://localhost/api/site/s1/solar-layout/manual', { method: 'DELETE' }), ctx);
    expect(del.headers.get('ETag')).toMatch(/^W\/"[0-9a-f]{32}"$/);
  });

  describe('iOS request shape (real cross-origin check)', () => {
    beforeEach(async () => {
      const actual = await vi.importActual<typeof import('@/lib/request-security')>('@/lib/request-security');
      mocks.isCrossOriginRequest.mockImplementation(actual.isCrossOriginRequest);
    });

    it('accepts PUT with a JSON body and no Origin header', async () => {
      const res = await PUT(
        new NextRequest('http://localhost/api/site/s1/solar-layout/manual', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(validBody),
        }),
        ctx,
      );
      expect(res.status).not.toBe(403);
      expect(res.status).toBe(200);
    });

    it('accepts DELETE with no Origin header', async () => {
      const res = await DELETE(new NextRequest('http://localhost/api/site/s1/solar-layout/manual', { method: 'DELETE' }), ctx);
      expect(res.status).toBe(200);
    });
  });
});
