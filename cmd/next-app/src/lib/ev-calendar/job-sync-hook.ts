import type { SiteLoadProfile, UpdateJobInput } from '../smart-shift-jobs';
import { carDrivingSettingsChanged } from '../smart-shift-jobs';
import { syncSiteCalendars } from './calendar-sync-service';
import { EvCalendarRepo } from './ev-calendar-repo';
import { VehicleSocRepo } from './vehicle-soc-repo';

/**
 * Handles EV-calendar side effects after a job mutation:
 * 1. Writes a fresh `manual` SoC anchor when current charge is updated via quick-edit or job edit.
 * 2. Triggers `syncSiteCalendars(siteId, ..., { force: true })` when a car's driving settings
 *    change (or a car job is added/removed) and the site has subscribed calendars.
 */
export async function syncEvCalendarAfterJobChange(params: {
    siteId: string;
    previousJob?: SiteLoadProfile | null;
    updatedJob?: SiteLoadProfile | null;
    patch?: UpdateJobInput;
    carCountDelta?: boolean;
}): Promise<void> {
    const { siteId, previousJob, updatedJob, patch, carCountDelta } = params;

    if (updatedJob?.kind === 'car' && updatedJob.carSettings) {
        const manualSocEdited =
            patch?.quickEditCarCharge?.current !== undefined
            || (patch?.carSettings !== undefined
                && previousJob?.carSettings?.initialStateOfCharge !== updatedJob.carSettings.initialStateOfCharge);
        if (manualSocEdited) {
            await new VehicleSocRepo().record(siteId, updatedJob.id, {
                socPct: updatedJob.carSettings.initialStateOfCharge,
                source: 'manual',
                confidence: 'anchored',
                recordedAt: new Date(),
            });
        }
    }

    const shouldResync =
        Boolean(carCountDelta)
        || (updatedJob?.kind === 'car'
            && carDrivingSettingsChanged(previousJob?.carSettings ?? null, updatedJob.carSettings ?? null));

    if (!shouldResync) return;
    const calendarRepo = new EvCalendarRepo();
    if (!(await calendarRepo.hasSubscriptions(siteId))) return;
    await syncSiteCalendars(siteId, undefined, { force: true }).catch(() => undefined);
}
