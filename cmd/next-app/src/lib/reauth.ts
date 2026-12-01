import { cookies } from 'next/headers';
import { getCurrentUser } from './auth-checks';
import { UserRepo } from './user-repo';
import { requiresTeslaReconnect } from './tesla-refresh-outcome';
import type { ReauthReason } from './reauth-reason';

export type { ReauthReason } from './reauth-reason';

export async function resolveReauthReason(options: { requireTesla?: boolean } = {}): Promise<ReauthReason | null> {
    const cookieStore = await cookies();
    if (!cookieStore.get('site_auth')?.value) return 'signed-out';

    const user = await getCurrentUser();
    if (!user) return 'session-expired';
    if (options.requireTesla === false) return null;

    const state = await new UserRepo().getTeslaConnectionState(user.id);
    if (!state || !state.has_refresh_token || requiresTeslaReconnect(state)) return 'tesla-reconnect';
    return null;
}
