import type { LoadGlyph } from './load-profiles';
import type { MobileLivePowerContract } from './mobile-dashboard-contract';

export interface SiteLiveSparklinePoint {
    timestamp: string;
    watts: number;
}

export interface SiteLiveSparklines {
    solar: SiteLiveSparklinePoint[];
    grid: SiteLiveSparklinePoint[];
    load: SiteLiveSparklinePoint[];
}

export interface SiteLiveSparklineScale {
    minWatts: number;
    maxWatts: number;
}

export interface SiteLiveSparklineScales {
    solar: SiteLiveSparklineScale;
    grid: SiteLiveSparklineScale;
    load: SiteLiveSparklineScale;
}

export interface SiteLiveDataHeadroom {
    surplusKwh: number;
    periodName: string;
    glyph: LoadGlyph | null;
    profileLabel: string | null;
}

export class SiteLiveDataFetchError extends Error {
    readonly status: number;
    readonly code: string | null;

    constructor(status: number, message: string, code: string | null = null) {
        super(message);
        this.name = 'SiteLiveDataFetchError';
        this.status = status;
        this.code = code;
    }
}

export function isValidSiteId(siteId: string | null | undefined): siteId is string {
    return Boolean(siteId && siteId !== 'undefined');
}

export interface FetchSitePowerOptions {
    /** Read the 60-second cached reading instead of forcing a Tesla poll. */
    cached?: boolean;
    signal?: AbortSignal;
    fetch?: typeof fetch;
}

/** `GET /api/site/[id]/power`: live watts and charge only, no history reads. */
export async function fetchSitePower(siteId: string, options: FetchSitePowerOptions = {}): Promise<MobileLivePowerContract> {
    const fetchFn = options.fetch ?? fetch;
    const query = options.cached ? '?cached=1' : '';
    const response = await fetchFn(`/api/site/${encodeURIComponent(siteId)}/power${query}`, { signal: options.signal });
    if (!response.ok) {
        let code: string | null = null;
        try {
            const body = await response.json() as { code?: unknown };
            code = typeof body?.code === 'string' ? body.code : null;
        } catch {
            code = null;
        }
        throw new SiteLiveDataFetchError(response.status, `Failed to fetch site power (${response.status})`, code);
    }
    return response.json() as Promise<MobileLivePowerContract>;
}
