import { NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { pool } from '@/lib/db';
import type { DayYearFileEntry, DayYearFilesManifest } from '@/lib/day-year-files-contract';
import { archiveKeyPrefix, objectStoreFromEnv } from '@/lib/history-archive/config';
import { dayYearFileFolder, readCurrentYearFiles, YEAR_FILE_URL_SECONDS } from '@/lib/history-archive/day-year-files';
import { observeRoute, setLogContext, setRequestMetrics } from '@/lib/observability';
import { withRequestContext } from '@/lib/request-context';
import { siteHistoryStart } from '@/lib/site-history-start';
import { SiteRepo } from '@/lib/site-repo';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const ROUTE = '/api/site/[id]/days/years';
const PRIVATE_NO_STORE = 'private, no-store, max-age=0';

function json(body: unknown, status = 200): NextResponse {
    const text = JSON.stringify(body);
    setRequestMetrics({ responseBytes: Buffer.byteLength(text) });
    return new NextResponse(text, { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': PRIVATE_NO_STORE } });
}

/**
 * The site's settled years as downloadable day files: each entry is the `/days` day records of one
 * year, gzipped in R2, with a presigned GET valid for five minutes. Only files that still match
 * every day of their year are listed; anything not listed stays on `/days`. Never calls Tesla.
 * Design: docs/superpowers/specs/2026-11-30-day-year-files-design.md.
 */
export function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<NextResponse> {
    return observeRoute(ROUTE, () => listYearFiles(params))(request);
}

async function listYearFiles(params: Promise<{ id: string }>): Promise<NextResponse> {
    return withRequestContext(async () => {
        try {
            const { id: siteId } = await params;
            setLogContext({ siteId });
            if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);
            const repo = new SiteRepo();
            const site = await repo.getSite(siteId);
            if (!site) return json({ error: 'Site not found' }, 404);
            const timeZone = site.timezone;
            const historyStart = siteHistoryStart(site.installed, await repo.getHistoryBackfillFrom(siteId), timeZone).toString();
            const now = new Date();
            const expiresAt = new Date(+now + YEAR_FILE_URL_SECONDS * 1000).toISOString();
            const objects = objectStoreFromEnv();
            const years: DayYearFileEntry[] = [];
            if (objects) {
                // Defence in depth: rows are selected by this site, and a key must also sit in its folder.
                const folder = dayYearFileFolder({ prefix: archiveKeyPrefix(), siteId });
                for (const file of await readCurrentYearFiles(pool, siteId, objects.bucket, now)) {
                    if (!file.objectKey.startsWith(folder)) continue;
                    years.push({
                        year: file.year, version: file.digest, sha256: file.sha256, bytes: file.bytes, days: file.dayCount,
                        url: await objects.signedGetUrl(file.objectKey, YEAR_FILE_URL_SECONDS),
                    });
                }
            }
            setRequestMetrics({ years: years.length });
            const body: DayYearFilesManifest = { version: 1, timeZone, historyStart, expiresAt, years };
            return json(body);
        } catch (error) {
            console.error('[site-day-years] request failed:', error);
            return json({ error: 'Failed to list year files' }, 500);
        }
    });
}
