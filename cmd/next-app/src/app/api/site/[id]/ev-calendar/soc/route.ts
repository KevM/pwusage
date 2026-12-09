import { after, NextRequest, NextResponse } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { getEvCalendarForecastForSite } from '@/lib/ev-calendar/ev-calendar-forecast-service';
import { EvCalendarRepo } from '@/lib/ev-calendar/ev-calendar-repo';
import { VehicleSocRepo, VehicleSocValidationError } from '@/lib/ev-calendar/vehicle-soc-repo';
import { resolveCarDrivingSettings, snapCarCharge } from '@/lib/smart-shift-jobs';
import { SmartShiftJobsNotFoundError, SmartShiftJobsRepo } from '@/lib/smart-shift-jobs-repo';

export const dynamic = 'force-dynamic';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

function isJsonContentType(req: NextRequest): boolean {
    const contentType = req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    return contentType === 'application/json';
}

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
    return observeRoute('/api/site/[id]/ev-calendar/soc', async () => {
        if (isCrossOriginRequest(req)) return json({ error: 'Cross-origin requests are not allowed' }, 403);
        if (!isJsonContentType(req)) return json({ error: 'Content-Type must be application/json' }, 415);

        const { id: siteId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);

        const body = (await req.json().catch(() => null)) as {
            action?: unknown;
            vehicleJobId?: unknown;
            socPct?: unknown;
            chargeEndedAt?: unknown;
        } | null;
        if (!body || typeof body !== 'object') return json({ error: 'Invalid request body' }, 400);

        const socRepo = new VehicleSocRepo();
        const jobsRepo = new SmartShiftJobsRepo();
        const calendarRepo = new EvCalendarRepo();
        const scheduleBackground = (fn: () => Promise<void>) => {
            try { after(fn); } catch { /* Outside request lifecycle */ }
        };

        try {
            if (body.action === 'dismiss_charge') {
                if (typeof body.chargeEndedAt !== 'string') {
                    return json({ error: 'Missing chargeEndedAt.' }, 400);
                }
                const endedAt = new Date(body.chargeEndedAt);
                await socRepo.dismissDetectedCharge(siteId, endedAt);
                const forecast = await getEvCalendarForecastForSite(siteId, {
                    syncIfStale: false,
                    scheduleBackground: fn => {
                        try { after(fn); } catch { /* Outside request lifecycle */ }
                    },
                });
                return json({ forecast }, 200);
            }

            if (body.action !== 'manual' && body.action !== 'confirm_charge') {
                return json({ error: 'Invalid action.' }, 400);
            }
            if (typeof body.vehicleJobId !== 'string' || !body.vehicleJobId.trim()) {
                return json({ error: 'Missing vehicleJobId.' }, 400);
            }
            if (typeof body.socPct !== 'number' || !Number.isFinite(body.socPct)) {
                return json({ error: 'Charge must be between 0% and 100%.' }, 400);
            }

            const vehicleJobId = body.vehicleJobId.trim();
            const source = body.action === 'confirm_charge' ? 'detected_charge' : 'manual';
            const now = new Date();
            const chargeEndedAt = body.action === 'confirm_charge' && typeof body.chargeEndedAt === 'string'
                ? new Date(body.chargeEndedAt)
                : null;
            if (chargeEndedAt && !Number.isFinite(chargeEndedAt.getTime())) {
                return json({ error: 'Invalid time.' }, 400);
            }

            let effectiveSocPct = body.socPct;
            let effectiveChargeEndedAt = chargeEndedAt;

            if (body.action === 'confirm_charge') {
                // Prune any trips that finished since the client rendered the prompt, then recompute
                // the detected-charge proposal server-side so stale client estimates cannot overwrite
                // intervening driving deductions.
                const jobsBefore = await jobsRepo.listOrSeed(siteId);
                const pruneCars = jobsBefore
                    .filter(j => j.kind === 'car' && j.carSettings)
                    .map(j => ({
                        jobId: j.id,
                        capacityKwh: j.carSettings!.capacityKwh,
                        initialStateOfCharge: j.carSettings!.initialStateOfCharge,
                        driving: resolveCarDrivingSettings(j.carSettings!),
                        createdAt: j.createdAt ?? null,
                    }));
                if (pruneCars.length > 0 && typeof calendarRepo.pruneFinishedTrips === 'function') {
                    await calendarRepo.pruneFinishedTrips(siteId, now, pruneCars);
                }
                const freshForecast = await getEvCalendarForecastForSite(siteId, {
                    syncIfStale: false,
                    now,
                    scheduleBackground,
                });
                const detected = freshForecast?.detectedCharge ?? null;
                const candidate = detected?.candidates.find(c => c.vehicleJobId === vehicleJobId) ?? null;
                const endedMatches = !chargeEndedAt
                    || (detected !== null && Date.parse(detected.chargeEndedAt) === chargeEndedAt.getTime());
                if (!detected || !candidate || !endedMatches) {
                    return json({ snapshot: null, jobs: jobsBefore, forecast: freshForecast }, 200);
                }
                effectiveSocPct = candidate.estimatedSocPct;
                effectiveChargeEndedAt = new Date(detected.chargeEndedAt);
            }

            // `effectiveSocPct` reflects the car's current-time percentage (already drifted through `now`),
            // so anchor the snapshot at `now` while consuming the detected charge at `effectiveChargeEndedAt`.
            const snapshot = await socRepo.record(siteId, vehicleJobId, {
                socPct: effectiveSocPct,
                source,
                confidence: 'anchored',
                recordedAt: now,
            });
            if (!snapshot) return json({ error: 'Electric car job not found.' }, 404);

            // Supersede any uncorrected drift snapshots since the charge ended / anchor time.
            await socRepo.supersedeDriftSnapshotsAfter(siteId, vehicleJobId, effectiveChargeEndedAt ?? now);
            // Consume a confirmed detected charge site-wide so another car on the site isn't offered the same run.
            if (body.action === 'confirm_charge') {
                await socRepo.dismissDetectedCharge(siteId, effectiveChargeEndedAt ?? now);
            }

            // Sync quick-edit current charge slider to the confirmed/manual percentage.
            await jobsRepo.update(siteId, vehicleJobId, {
                quickEditCarCharge: { current: snapCarCharge(effectiveSocPct) },
            });

            const [jobs, forecast] = await Promise.all([
                jobsRepo.listOrSeed(siteId),
                getEvCalendarForecastForSite(siteId, {
                    syncIfStale: false,
                    scheduleBackground,
                }),
            ]);
            return json({ snapshot, jobs, forecast }, 200);
        } catch (error) {
            if (error instanceof VehicleSocValidationError) return json({ error: error.message }, 400);
            if (error instanceof SmartShiftJobsNotFoundError) return json({ error: error.message }, 404);
            throw error;
        }
    })(req);
}
