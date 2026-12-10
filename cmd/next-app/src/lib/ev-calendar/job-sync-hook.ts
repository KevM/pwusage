import type { SiteLoadProfile, UpdateJobInput } from '../smart-shift-jobs';
import { carDrivingSettingsChanged, resolveCarDrivingSettings } from '../smart-shift-jobs';
import { SmartShiftJobsRepo } from '../smart-shift-jobs-repo';
import { syncSiteCalendars } from './calendar-sync-service';
import { EvCalendarRepo } from './ev-calendar-repo';
import { resolveVehicleCurrentSoc, VehicleSocRepo } from './vehicle-soc-repo';

function baselineDriftSettingsChanged(
    prev: SiteLoadProfile['carSettings'] | undefined,
    next: SiteLoadProfile['carSettings'] | undefined,
): boolean {
    if (!prev || !next) return false;
    const prevDriving = resolveCarDrivingSettings(prev);
    const nextDriving = resolveCarDrivingSettings(next);
    return prevDriving.dailyBaselineMiles !== nextDriving.dailyBaselineMiles
        || prevDriving.efficiencyMiPerKwh !== nextDriving.efficiencyMiPerKwh
        || prevDriving.chargingEfficiency !== nextDriving.chargingEfficiency
        || prev.capacityKwh !== next.capacityKwh;
}

/**
 * Handles EV-calendar side effects after a job mutation:
 * 1. Writes a fresh `manual` SoC anchor when current charge is updated via quick-edit or job edit.
 * 2. When baseline-drift settings change without a manual SoC edit, reconciles elapsed driving
 *    under the previous settings and writes an `estimated_drift` boundary snapshot so the new
 *    baseline applies prospectively instead of retroactively over prior days.
 * 3. Triggers `syncSiteCalendars(siteId, ..., { force: true })` when a car's driving settings
 *    change (or a car job is added/removed) and the site has subscribed calendars.
 */
export async function syncEvCalendarAfterJobChange(params: {
    siteId: string;
    previousJob?: SiteLoadProfile | null;
    previousJobs?: readonly SiteLoadProfile[];
    updatedJob?: SiteLoadProfile | null;
    patch?: UpdateJobInput;
    carCountDelta?: boolean;
}): Promise<void> {
    const { siteId, previousJob, previousJobs, updatedJob, patch, carCountDelta } = params;
    const now = new Date();
    const socRepo = new VehicleSocRepo();
    const calendarRepo = new EvCalendarRepo();

    if (updatedJob?.kind === 'car' && updatedJob.carSettings) {
        const manualSocEdited =
            patch?.quickEditCarCharge?.current !== undefined
            || (patch?.carSettings !== undefined
                && previousJob?.carSettings?.initialStateOfCharge !== updatedJob.carSettings.initialStateOfCharge);
        if (manualSocEdited) {
            await socRepo.record(siteId, updatedJob.id, {
                socPct: updatedJob.carSettings.initialStateOfCharge,
                source: 'manual',
                confidence: 'anchored',
                recordedAt: now,
            });
        } else if (
            previousJob?.kind === 'car'
            && previousJob.carSettings
            && baselineDriftSettingsChanged(previousJob.carSettings, updatedJob.carSettings)
        ) {
            if (typeof calendarRepo.pruneFinishedTrips === 'function') {
                const allJobs = previousJobs
                    ?? (await new SmartShiftJobsRepo().list(siteId).catch(() => [previousJob]))
                        .map(job => (job.id === previousJob.id ? previousJob : job));
                const pruneCars = allJobs
                    .filter((job): job is SiteLoadProfile & { carSettings: NonNullable<SiteLoadProfile['carSettings']> } =>
                        job.kind === 'car' && Boolean(job.carSettings))
                    .map(job => {
                        const effective = job.id === previousJob.id ? previousJob : job;
                        return {
                            jobId: effective.id,
                            capacityKwh: effective.carSettings!.capacityKwh,
                            initialStateOfCharge: effective.carSettings!.initialStateOfCharge,
                            driving: resolveCarDrivingSettings(effective.carSettings!),
                            createdAt: effective.createdAt ?? effective.updatedAt ?? null,
                        };
                    });
                if (pruneCars.length > 0) {
                    await calendarRepo.pruneFinishedTrips(siteId, now, pruneCars).catch(() => undefined);
                }
            }
            const latest = typeof socRepo.latest === 'function'
                ? await socRepo.latest(siteId, updatedJob.id)
                : null;
            const reconciled = resolveVehicleCurrentSoc(previousJob, latest, now);
            await socRepo.record(siteId, updatedJob.id, {
                socPct: reconciled.socPct,
                unclampedSocPct: reconciled.unclampedSocPct ?? null,
                source: 'estimated_drift',
                confidence: 'estimated',
                recordedAt: now,
            });
        }
    }

    const shouldResync =
        Boolean(carCountDelta)
        || (updatedJob?.kind === 'car'
            && carDrivingSettingsChanged(previousJob?.carSettings ?? null, updatedJob.carSettings ?? null));

    if (!shouldResync) return;
    if (!(await calendarRepo.hasSubscriptions(siteId))) return;
    await syncSiteCalendars(siteId, undefined, { force: true }).catch(() => undefined);
}
