import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
    recordSocMock,
    latestSocMock,
    hasSubscriptionsMock,
    pruneFinishedTripsMock,
    syncSiteCalendarsMock,
} = vi.hoisted(() => ({
    recordSocMock: vi.fn(),
    latestSocMock: vi.fn(),
    hasSubscriptionsMock: vi.fn(),
    pruneFinishedTripsMock: vi.fn(),
    syncSiteCalendarsMock: vi.fn(),
}));

vi.mock('./vehicle-soc-repo', async () => {
    const actual = await vi.importActual<typeof import('./vehicle-soc-repo')>('./vehicle-soc-repo');
    return {
        ...actual,
        VehicleSocRepo: class {
            record = recordSocMock;
            latest = latestSocMock;
        },
    };
});

vi.mock('./ev-calendar-repo', () => ({
    EvCalendarRepo: class {
        hasSubscriptions = hasSubscriptionsMock;
        pruneFinishedTrips = pruneFinishedTripsMock;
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
        latestSocMock.mockResolvedValue(null);
        hasSubscriptionsMock.mockResolvedValue(true);
        pruneFinishedTripsMock.mockResolvedValue(0);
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

    it('reconciles previous baseline settings and writes a boundary snapshot before applying new baseline mileage', async () => {
        const previous: SiteLoadProfile = {
            ...baseCar,
            carSettings: {
                ...baseCar.carSettings!,
                capacityKwh: 60,
                initialStateOfCharge: 80,
                efficiencyMiPerKwh: 3,
                dailyBaselineMiles: 0,
            },
        };
        const updated: SiteLoadProfile = {
            ...previous,
            carSettings: { ...previous.carSettings!, dailyBaselineMiles: 30 },
        };

        const otherCar: SiteLoadProfile = {
            ...baseCar,
            id: 'car-2',
            name: 'Bolt',
            isSelected: false,
            carSettings: { ...baseCar.carSettings!, initialStateOfCharge: 60 },
        };

        await syncEvCalendarAfterJobChange({
            siteId: 'site-1',
            previousJob: previous,
            previousJobs: [previous, otherCar],
            updatedJob: updated,
            patch: { carSettings: updated.carSettings },
        });

        expect(pruneFinishedTripsMock).toHaveBeenCalledWith(
            'site-1',
            expect.any(Date),
            [
                expect.objectContaining({ jobId: 'car-1', initialStateOfCharge: 80 }),
                expect.objectContaining({ jobId: 'car-2', initialStateOfCharge: 60 }),
            ],
        );
        expect(recordSocMock).toHaveBeenCalledWith('site-1', 'car-1', expect.objectContaining({
            socPct: 80,
            unclampedSocPct: null,
            source: 'estimated_drift',
            confidence: 'estimated',
        }));
        expect(syncSiteCalendarsMock).toHaveBeenCalledWith('site-1', undefined, { force: true });
    });

    it('preserves negative unclampedSocPct across driving-settings boundary snapshots', async () => {
        latestSocMock.mockResolvedValue({
            id: 7,
            vehicleJobId: 'car-1',
            socPct: 0,
            unclampedSocPct: -10,
            source: 'estimated_drift',
            confidence: 'estimated',
            recordedAt: '2026-12-09T12:00:00Z',
        });
        const previous: SiteLoadProfile = {
            ...baseCar,
            carSettings: { ...baseCar.carSettings!, capacityKwh: 60, initialStateOfCharge: 20, dailyBaselineMiles: 0 },
        };
        const updated: SiteLoadProfile = {
            ...previous,
            carSettings: { ...previous.carSettings!, dailyBaselineMiles: 20 },
        };

        await syncEvCalendarAfterJobChange({
            siteId: 'site-1',
            previousJob: previous,
            previousJobs: [previous],
            updatedJob: updated,
            patch: { carSettings: updated.carSettings },
        });

        expect(recordSocMock).toHaveBeenCalledWith('site-1', 'car-1', expect.objectContaining({
            socPct: 0,
            unclampedSocPct: -10,
            source: 'estimated_drift',
            confidence: 'estimated',
        }));
    });
});
