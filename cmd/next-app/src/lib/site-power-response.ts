import { NextResponse } from 'next/server';
import { buildMobileLivePowerContract } from './mobile-dashboard-contract';
import { refreshLiveStatus } from './today-refresh';

const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' };

export interface SitePowerResponseOptions {
    /** When true, reads the 60-second cached live reading instead of forcing a Tesla poll. */
    cached?: boolean;
}

/**
 * Shared live-power response builder used by both `GET /api/site/[id]/power`
 * and `GET /api/site/[id]/live?view=power` so the contract stays identical.
 */
export async function buildSitePowerResponse(
    siteId: string,
    options: SitePowerResponseOptions = {},
): Promise<NextResponse> {
    const result = await refreshLiveStatus(
        siteId,
        options.cached
            ? { cacheTtlMs: 60 * 1000, liveOnly: true }
            : { force: true, liveOnly: true },
    );
    if (result.status === 'connection-required' || result.status === 'no-tokens') {
        return NextResponse.json(
            { error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED' },
            { status: 409, headers: NO_STORE_HEADERS },
        );
    }
    if (result.status === 'site-not-found') {
        return NextResponse.json(
            { error: 'Site not found' },
            { status: 404, headers: NO_STORE_HEADERS },
        );
    }
    if (!result.liveStatus) {
        return NextResponse.json(
            { error: 'Live readings unavailable' },
            { status: 503, headers: NO_STORE_HEADERS },
        );
    }
    return NextResponse.json(
        buildMobileLivePowerContract({
            siteID: siteId,
            live: result.liveStatus,
            now: new Date(),
        }),
        { headers: NO_STORE_HEADERS },
    );
}
