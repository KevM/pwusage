export const dynamic = 'force-dynamic';

import { after, NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { warmPWUsageCoreWasm } from '@/lib/pwusage-core-wasm';
import { buildSmartShiftPresentation } from '@/lib/smart-shift-presentation';
import { parseSmartShiftJobPick, smartShiftJobCookieName } from '@/lib/smart-shift-job-pick';
import { evaluateSmartShiftForSite } from '@/lib/smart-shift-service';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/smart-shift', async () => {
        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) {
            return json({ error: 'Unauthorized' }, 401);
        }

        warmPWUsageCoreWasm();

        const refreshStale = req.nextUrl.searchParams.get('refreshStale') === '1';
        const jobId = req.nextUrl.searchParams.get('jobId') ?? undefined;

        const jobPick =
            jobId ?? parseSmartShiftJobPick(req.cookies.get(smartShiftJobCookieName(siteId))?.value);

        const model = await evaluateSmartShiftForSite(siteId, {
            refreshStale,
            jobPick,
            scheduleBackground: fn => {
                try {
                    after(fn);
                } catch {
                    // Outside Next.js request lifecycle (e.g. unit tests).
                }
            },
        });

        if (!model) {
            return json({ error: 'Site not found' }, 404);
        }

        const presentation = buildSmartShiftPresentation(model, { jobId });
        return json({ model, presentation }, 200);
    })(req);
}
