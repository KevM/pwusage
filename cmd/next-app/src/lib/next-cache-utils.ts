import { revalidateTag } from 'next/cache';

export function isNextCacheUnavailableError(error: unknown): boolean {
    if (!(error instanceof Error)) return false;
    return /incrementalCache|staticGenerationAsyncStorage|headers|workUnitAsyncStorage/i.test(error.message);
}

export function siteConfigTag(siteId: string): string {
    return `site-config:${siteId}`;
}

export function cycleRollupTag(siteId: string): string {
    const rawSiteId = siteId.startsWith('mobile:') ? siteId.slice('mobile:'.length) : siteId;
    return `cycle-rollup:${rawSiteId}`;
}

export function revalidateTagImmediate(tag: string): void {
    try {
        revalidateTag(tag, { expire: 0 });
    } catch {
        // No-op outside Next.js request/cache context (e.g. Vitest or CLI scripts).
    }
}

export function revalidateSiteConfig(siteId: string): void {
    revalidateTagImmediate(siteConfigTag(siteId));
}

export function revalidateCycleRollup(siteId: string): void {
    revalidateTagImmediate(cycleRollupTag(siteId));
}
