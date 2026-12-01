import { NextResponse } from 'next/server';
import { resolveReauthReason } from '@/lib/reauth';
import { observeRoute } from '@/lib/observability';

export const dynamic = 'force-dynamic';

async function handler(): Promise<NextResponse> {
    const reason = await resolveReauthReason();
    const headers = { 'Cache-Control': 'private, no-store' };
    if (!reason) return new NextResponse(null, { status: 204, headers });
    if (reason === 'signed-out' || reason === 'session-expired') {
        return NextResponse.json({ error: 'Unauthorized', reason }, { status: 401, headers });
    }
    return NextResponse.json({ error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED' }, { status: 409, headers });
}

export const GET = observeRoute('/api/auth/status', async () => handler());
