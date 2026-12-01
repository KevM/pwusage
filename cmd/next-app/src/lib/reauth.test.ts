import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  getCurrentUser: vi.fn(),
  getTeslaConnectionState: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: mocks.cookies }));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/user-repo', () => ({
  UserRepo: class { getTeslaConnectionState = mocks.getTeslaConnectionState; },
}));

import { resolveReauthReason } from './reauth';

describe('resolveReauthReason', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.cookies.mockResolvedValue({ get: vi.fn(() => ({ value: 'session' })) });
    mocks.getCurrentUser.mockResolvedValue({ id: 'user-1' });
    mocks.getTeslaConnectionState.mockResolvedValue({ is_active: true, auth_status: 'active', tesla_refresh_state: 'ready', has_refresh_token: true });
  });

  it('returns signed-out when there is no site_auth cookie', async () => {
    mocks.cookies.mockResolvedValue({ get: vi.fn(() => undefined) });
    await expect(resolveReauthReason()).resolves.toBe('signed-out');
    expect(mocks.getCurrentUser).not.toHaveBeenCalled();
  });

  it('returns session-expired when the cookie fails DB validation', async () => {
    mocks.getCurrentUser.mockResolvedValue(null);
    await expect(resolveReauthReason()).resolves.toBe('session-expired');
  });

  it('returns tesla-reconnect when the user has no refresh token', async () => {
    mocks.getTeslaConnectionState.mockResolvedValue({ tesla_refresh_state: 'ready', has_refresh_token: false });
    await expect(resolveReauthReason()).resolves.toBe('tesla-reconnect');
  });

  it('returns tesla-reconnect when tesla_refresh_state is reconnect_required', async () => {
    mocks.getTeslaConnectionState.mockResolvedValue({ has_refresh_token: true, tesla_refresh_state: 'reconnect_required' });
    await expect(resolveReauthReason()).resolves.toBe('tesla-reconnect');
  });

  it('returns null for a valid session with a usable connection', async () => {
    await expect(resolveReauthReason()).resolves.toBeNull();
  });

  it('skips the Tesla check when requireTesla is false', async () => {
    await expect(resolveReauthReason({ requireTesla: false })).resolves.toBeNull();
    expect(mocks.getTeslaConnectionState).not.toHaveBeenCalled();
  });
});
