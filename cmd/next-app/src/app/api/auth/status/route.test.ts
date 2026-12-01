import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ resolveReauthReason: vi.fn() }));
vi.mock('@/lib/reauth', () => ({ resolveReauthReason: mocks.resolveReauthReason }));

import { GET } from './route';

describe('GET /api/auth/status', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 204 when no reauthentication is needed', async () => {
    mocks.resolveReauthReason.mockResolvedValue(null);
    const response = await GET(new Request('https://pwusage.test/api/auth/status'));
    expect(response.status).toBe(204);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it.each(['signed-out', 'session-expired'] as const)('returns 401 for %s', async reason => {
    mocks.resolveReauthReason.mockResolvedValue(reason);
    const response = await GET(new Request('https://pwusage.test/api/auth/status'));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Unauthorized', reason });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });

  it('returns 409 when Tesla must be reconnected', async () => {
    mocks.resolveReauthReason.mockResolvedValue('tesla-reconnect');
    const response = await GET(new Request('https://pwusage.test/api/auth/status'));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED' });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });
});
