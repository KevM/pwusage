export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import {
    SmartShiftJobsNotFoundError,
    SmartShiftJobsRepo,
    SmartShiftJobsValidationError,
} from '@/lib/smart-shift-jobs-repo';
import type { CreateJobInput } from '@/lib/smart-shift-jobs';
import { syncEvCalendarAfterJobChange } from '@/lib/ev-calendar/job-sync-hook';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

function isJsonContentType(req: NextRequest): boolean {
    const contentType = req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    return contentType === 'application/json';
}

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/jobs', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) {
            return json({ error: 'Unauthorized' }, 401);
        }

        const repo = new SmartShiftJobsRepo();
        const jobs = await repo.listOrSeed(siteId);
        return json({ jobs }, 200);
    })(req);
}

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/jobs', async () => {
        if (isCrossOriginRequest(req)) {
            return json({ error: 'Cross-origin requests are not allowed' }, 403);
        }
        if (!isJsonContentType(req)) {
            return json({ error: 'Content-Type must be application/json' }, 415);
        }

        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) {
            return json({ error: 'Unauthorized' }, 401);
        }

        const body = (await req.json().catch(() => null)) as
            | (Partial<CreateJobInput> & { duplicateFromId?: unknown })
            | null;
        if (!body || typeof body !== 'object') {
            return json({ error: 'Invalid request body' }, 400);
        }

        const repo = new SmartShiftJobsRepo();
        try {
            if (typeof body.duplicateFromId === 'string' && body.duplicateFromId.trim().length > 0) {
                const jobs = await repo.duplicate(siteId, body.duplicateFromId.trim());
                return json({ jobs }, 201);
            }

            const created = await repo.create(siteId, {
                name: body.name ?? '',
                kind: body.kind as CreateJobInput['kind'],
                energyKwh: body.energyKwh,
                durationHours: body.durationHours,
                carSettings: body.carSettings ?? null,
                size: body.size ?? null,
                actionVerb: body.actionVerb ?? null,
                symbol: body.symbol ?? null,
            });
            if (created.kind === 'car') {
                await syncEvCalendarAfterJobChange({ siteId, updatedJob: created, carCountDelta: true }).catch(() => undefined);
            }
            const jobs = await repo.listOrSeed(siteId);
            return json({ job: created, jobs }, 201);
        } catch (error) {
            if (error instanceof SmartShiftJobsValidationError) {
                return json({ error: error.message }, 400);
            }
            if (error instanceof SmartShiftJobsNotFoundError) {
                return json({ error: error.message }, 404);
            }
            throw error;
        }
    })(req);
}

export function PATCH(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/jobs', async () => {
        if (isCrossOriginRequest(req)) {
            return json({ error: 'Cross-origin requests are not allowed' }, 403);
        }
        if (!isJsonContentType(req)) {
            return json({ error: 'Content-Type must be application/json' }, 415);
        }

        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) {
            return json({ error: 'Unauthorized' }, 401);
        }

        const body = (await req.json().catch(() => null)) as {
            orderedIds?: unknown;
            selectedId?: unknown;
        } | null;
        if (!body || typeof body !== 'object') {
            return json({ error: 'Invalid request body' }, 400);
        }

        const repo = new SmartShiftJobsRepo();
        try {
            if (Array.isArray(body.orderedIds) && body.orderedIds.every(id => typeof id === 'string')) {
                const jobs = await repo.reorder(siteId, body.orderedIds);
                return json({ jobs }, 200);
            }
            if (typeof body.selectedId === 'string' && body.selectedId.trim().length > 0) {
                const jobs = await repo.select(siteId, body.selectedId.trim());
                return json({ jobs }, 200);
            }
            return json({ error: 'Provide orderedIds or selectedId.' }, 400);
        } catch (error) {
            if (error instanceof SmartShiftJobsValidationError) {
                return json({ error: error.message }, 400);
            }
            if (error instanceof SmartShiftJobsNotFoundError) {
                return json({ error: error.message }, 404);
            }
            throw error;
        }
    })(req);
}
