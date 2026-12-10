import { NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { appleMapsCredentialsFromEnv, appleMapsJsToken } from '@/lib/ev-calendar/apple-maps-client';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/mapkit-token', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);

        const credentials = appleMapsCredentialsFromEnv();
        if (!credentials) return json({ token: null }, 200);

        const origin = req.nextUrl.origin;
        const token = appleMapsJsToken(credentials, origin);
        return json({ token }, 200);
    })(req);
}
