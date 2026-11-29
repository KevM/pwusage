import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  verifySiteAccess: vi.fn(),
  getSite: vi.fn(),
  importSetup: vi.fn(),
  getBySiteId: vi.fn(),
  getLayout: vi.fn(),
  acknowledgeReveal: vi.fn(),
  ensureActive: vi.fn(),
  reactivateForLocationChange: vi.fn(),
  getUserHistoryRetryAfter: vi.fn(),
  getStoredHistorySummary: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: mocks.verifySiteAccess }));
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
      importSetup = mocks.importSetup;
      getBySiteId = mocks.getLayout;
      acknowledgeReveal = mocks.acknowledgeReveal;
    },
  };
});
vi.mock('@/lib/history-onboarding-repo', () => ({
  HistoryOnboardingRepo: class {
    getBySiteId = mocks.getBySiteId;
    ensureActive = mocks.ensureActive;
    reactivateForLocationChange = mocks.reactivateForLocationChange;
    getUserHistoryRetryAfter = mocks.getUserHistoryRetryAfter;
    getStoredHistorySummary = mocks.getStoredHistorySummary;
  },
}));

import { POST } from './route';
import { GET } from '../../solar-system/route';
import { solarSystemEtag, type SolarSystemBody } from '@/lib/solar-system-body';

const layoutRow = () => ({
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
  manualSetAt: null,
  revealOwed: false,
  updatedAt: new Date('2026-11-29T10:00:00Z'),
});

const onboardingRow = () => ({ siteId: 's1', status: 'active' });

const request = (body: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
  new NextRequest('http://localhost/api/site/s1/solar-layout/import', {
    method: 'POST',
    headers,
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const ctx = { params: Promise.resolve({ id: 's1' }) };

describe('/api/site/[id]/solar-layout/import', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifySiteAccess.mockResolvedValue(true);
    mocks.getSite.mockResolvedValue({ id: 's1', user_id: 'u1', timezone: 'UTC' });
    mocks.importSetup.mockResolvedValue({
      row: layoutRow(),
      applied: { location: false, manualLayout: false, result: false },
    });
    mocks.getLayout.mockResolvedValue(layoutRow());
    mocks.getBySiteId.mockResolvedValue(onboardingRow());
    mocks.ensureActive.mockResolvedValue(onboardingRow());
    mocks.getUserHistoryRetryAfter.mockResolvedValue(null);
    mocks.getStoredHistorySummary.mockResolvedValue(null);
  });

  it('accepts the iOS request shape: JSON body and no Origin header', async () => {
    const res = await POST(request({}), ctx);
    expect(res.status).toBe(200);
  });

  it('activates onboarding without touching the row for an empty body', async () => {
    const res = await POST(request({}), ctx);
    expect(res.status).toBe(200);
    expect(mocks.importSetup).not.toHaveBeenCalled();
    expect(mocks.ensureActive).toHaveBeenCalledTimes(1);
    expect(mocks.ensureActive).toHaveBeenCalledWith('s1', expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/));
    const body = await res.json();
    expect(body.applied).toEqual({ location: false, manualLayout: false, result: false });
    expect(body.rejected).toEqual({});
  });

  it('applies a valid location and reports an invalid manual layout', async () => {
    const location = { latitude: 45.52, longitude: -122.68, source: 'searched' };
    const res = await POST(request({ location, manualLayout: { systems: [] } }), ctx);
    expect(res.status).toBe(200);
    expect(mocks.importSetup).toHaveBeenCalledWith('s1', { location });
    expect(mocks.ensureActive).toHaveBeenCalledTimes(1);
    const body = await res.json();
    expect(typeof body.rejected.manualLayout).toBe('string');
    expect(body.rejected.location).toBeUndefined();
  });

  it('an invalid result does not block the manual layout', async () => {
    const manualLayout = { systems: [{ faces: [{ panelCount: 10, panelWatts: 400 }] }] };
    const res = await POST(request({ manualLayout, result: { detectedAt: 'nope' } }), ctx);
    expect(res.status).toBe(200);
    expect(mocks.importSetup).toHaveBeenCalledTimes(1);
    const upload = mocks.importSetup.mock.calls[0][1];
    expect(upload.manualLayout.systems).toHaveLength(1);
    expect(upload.result).toBeUndefined();
    expect((await res.json()).rejected.result).toBeTruthy();
  });

  it('returns 400 and writes nothing when the body is not a JSON object', async () => {
    const res = await POST(request([1, 2]), ctx);
    expect(res.status).toBe(400);
    expect(mocks.importSetup).not.toHaveBeenCalled();
    expect(mocks.ensureActive).not.toHaveBeenCalled();
  });

  it('sends the same ETag as a following GET for unchanged rows', async () => {
    mocks.importSetup.mockResolvedValue({
      row: layoutRow(),
      applied: { location: false, manualLayout: true, result: false },
    });
    const res = await POST(request({ manualLayout: { systems: [{ faces: [{ panelCount: 1, panelWatts: 400 }] }] } }), ctx);
    const etag = res.headers.get('ETag');
    expect(etag).toMatch(/^W\/"[0-9a-f]{32}"$/);

    const full: SolarSystemBody & { applied?: unknown; rejected?: unknown } = await res.json();
    delete full.applied;
    delete full.rejected;
    expect(solarSystemEtag(full)).toBe(etag);

    const get = await GET(
      new NextRequest('http://localhost/api/site/s1/solar-system'),
      { params: Promise.resolve({ id: 's1' }) },
    );
    expect(get.headers.get('ETag')).toBe(etag);
  });

  it('warns and still answers when the site has no timezone', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    mocks.getSite.mockResolvedValue({ id: 's1', user_id: 'u1', timezone: null });
    const res = await POST(request({}), ctx);
    expect(res.status).toBe(200);
    expect(mocks.ensureActive).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('s1'));
    warn.mockRestore();
  });

  it('returns 401 without site access', async () => {
    mocks.verifySiteAccess.mockResolvedValue(false);
    const res = await POST(request({}), ctx);
    expect(res.status).toBe(401);
    expect(mocks.importSetup).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown site', async () => {
    mocks.getSite.mockResolvedValue(undefined);
    const res = await POST(request({}), ctx);
    expect(res.status).toBe(404);
    expect(mocks.importSetup).not.toHaveBeenCalled();
  });

  it('returns 415 for a non-JSON body', async () => {
    const res = await POST(request('x', { 'content-type': 'text/plain' }), ctx);
    expect(res.status).toBe(415);
    expect(mocks.importSetup).not.toHaveBeenCalled();
  });

  it('returns 403 for a cross-origin request', async () => {
    const res = await POST(
      request({}, { 'content-type': 'application/json', origin: 'https://evil.example' }),
      ctx,
    );
    expect(res.status).toBe(403);
    expect(mocks.importSetup).not.toHaveBeenCalled();
  });

  it('reactivates onboarding when the location was applied', async () => {
    mocks.importSetup.mockResolvedValue({
      row: layoutRow(),
      applied: { location: true, manualLayout: false, result: false },
    });
    await POST(request({ location: { latitude: 45.52, longitude: -122.68, source: 'searched' } }), ctx);
    expect(mocks.reactivateForLocationChange).toHaveBeenCalledWith('s1', { layoutCleared: false });
    expect(mocks.ensureActive).toHaveBeenCalledTimes(1);
  });

  it('does not reactivate onboarding when no location was applied', async () => {
    await POST(request({}), ctx);
    expect(mocks.reactivateForLocationChange).not.toHaveBeenCalled();
  });

  it('returns the applied flags and the presentation', async () => {
    mocks.importSetup.mockResolvedValue({
      row: layoutRow(),
      applied: { location: false, manualLayout: true, result: false },
    });
    const res = await POST(request({ manualLayout: { systems: [{ faces: [{ panelCount: 1, panelWatts: 400 }] }] } }), ctx);
    const body = await res.json();
    expect(body.applied).toEqual({ location: false, manualLayout: true, result: false });
    expect(body.solarLayout.siteId).toBe('s1');
    expect(body.onboarding).toEqual({ siteId: 's1', status: 'active' });
    expect(body.presentation).toBeTruthy();
    expect(mocks.getBySiteId).not.toHaveBeenCalled();
    expect(mocks.getLayout).not.toHaveBeenCalled();
  });
});
