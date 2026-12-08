import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    recordSocMock,
    hasSubscriptionsMock,
    syncSiteCalendarsMock,
} = vi.hoisted(() => ({
    recordSocMock: vi.fn(),
    hasSubscriptionsMock: vi.fn(),
    syncSiteCalendarsMock: vi.fn(),
}));

vi.mock('./vehicle-soc-repo', () => ({
    VehicleSocRepo: class {
        record = recordSocMock;
    },
}));

vi.mock('./ev-calendar-repo', () => ({
    EvCalendarRepo: class {
        hasSubscriptions = hasSubscriptionsMock;
    },
}));

vi.mock('./calendar-sync-service', () => ({
    syncSiteCalendars: syncSiteCalendarsMock,
}));

import type { SiteLoadProfile } from '../smart-shift-jobs';
import { syncEvCalendarAfterJobChange } from './job-sync-hook';

const baseCar: SiteLoadProfile = {
    id: 'car-1',
    name: 'Model Y',
    kind: 'car',
    energyKwh: 30,
    durationHours: 4,
    sortOrder: 0,
    isSelected: true,
    isLastEv: true,
    carSettings: {
        capacityKwh: 75,
        initialStateOfCharge: 40,
        targetStateOfCharge: 80,
        chargingLevel: 'level2',
        efficiencyMiPerKwh: 3.5,
        chargingEfficiency: 0.9,
        calendarTags: [],
        isDefaultCalendarCar: false,
        comfortFloorPct: 20,
        dailyBaselineMiles: 10,
    },
};

describe('syncEvCalendarAfterJobChange', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        recordSocMock.mockResolvedValue({});
        hasSubscriptionsMock.mockResolvedValue(true);
        syncSiteCalendarsMock.mockResolvedValue({ status: 'ok' });
    });

    it('writes a manual SoC anchor when quickEditCarCharge updates current SoC', async () => {
        const updated: SiteLoadProfile = {
            ...baseCar,
            carSettings: { ...baseCar.carSettings!, initialStateOfCharge: 65 },
        };

        await syncEvCalendarAfterJobChange({
            siteId: 'site-1',
            previousJob: baseCar,
            updatedJob: updated,
            patch: { quickEditCarCharge: { current: 65 } },
        });

        expect(recordSocMock).toHaveBeenCalledWith('site-1', 'car-1', expect.objectContaining({
            socPct: 65,
            source: 'manual',
            confidence: 'anchored',
        }));
        expect(syncSiteCalendarsMock).not.toHaveBeenCalled();
    });

    it('triggers forced calendar sync when driving settings change on a subscribed site', async () => {
        const updated: SiteLoadProfile = {
            ...baseCar,
            carSettings: { ...baseCar.carSettings!, efficiencyMiPerKwh: 2.9 },
        };

        await syncEvCalendarAfterJobChange({
            siteId: 'site-1',
            previousJob: baseCar,
            updatedJob: updated,
            patch: { carSettings: updated.carSettings },
        });

        expect(syncSiteCalendarsMock).toHaveBeenCalledWith('site-1', undefined, { force: true });
    });

    it('skips calendar sync when no subscriptions exist', async () => {
        hasSubscriptionsMock.mockResolvedValue(false);
        const updated: SiteLoadProfile = {
            ...baseCar,
            carSettings: { ...baseCar.carSettings!, comfortFloorPct: 30 },
        };

        await syncEvCalendarAfterJobChange({
            siteId: 'site-1',
            previousJob: baseCar,
            updatedJob: updated,
            patch: { carSettings: updated.carSettings },
        });

        expect(syncSiteCalendarsMock).not.toHaveBeenCalled();
    });
});
