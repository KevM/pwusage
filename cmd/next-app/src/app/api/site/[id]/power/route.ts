import { NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { withRequestContext } from '@/lib/request-context';
import { buildSitePowerResponse } from '@/lib/site-power-response';
import { isTeslaAuthError } from '@/lib/tesla-client';

export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' };

async function handleGET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
    return withRequestContext(async () => {
        try {
            const { id: siteId } = await params;
            if (!siteId) {
                return NextResponse.json({ error: 'Missing siteId' }, { status: 400, headers: NO_STORE_HEADERS });
            }

            if (!(await verifySiteAccess(siteId))) {
                return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE_HEADERS });
            }

            setLogContext({ siteId });
            const cached = new URL(request.url).searchParams.get('cached') === '1';
            return await buildSitePowerResponse(siteId, { cached });
        } catch (error) {
            console.error('[site-power] error:', error);
            if (isTeslaAuthError(error)) {
                return NextResponse.json(
                    { error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED' },
                    { status: 409, headers: NO_STORE_HEADERS },
                );
            }
            return NextResponse.json(
                { error: 'Failed to fetch site live power' },
                { status: 500, headers: NO_STORE_HEADERS },
            );
        }
    });
}

export function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<NextResponse> {
    return observeRoute('/api/site/[id]/power', (req: Request) => handleGET(req, context))(request);
}
