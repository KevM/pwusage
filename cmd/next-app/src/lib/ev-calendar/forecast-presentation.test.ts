import { describe, expect, it } from 'vitest';
import {
    formatBillPlannedEvFunding,
    formatBillPlannedEvHeadline,
    formatCharge1Summary,
    formatCharge2Summary,
    formatDetectedChargeBanner,
    formatEstimatedBatterySummary,
} from './forecast-presentation';

describe('forecast-presentation', () => {
    it('formats Next-2-Charges and Bill Outlook copy per voice-and-terms', () => {
        const nowIso = '2026-12-07T18:00:00Z';
        const tz = 'America/Los_Angeles';
        const charge1 = {
            startAt: '2026-12-08T04:00:00Z', // 8 PM PST Dec 7
            endAt: '2026-12-08T06:30:00Z',
            deadlineAt: '2026-12-09T16:00:00Z',
            wallKwh: 22.4,
            fromSocPct: 45,
            toSocPct: 80,
            periodName: 'Off-Peak',
            estimatedCost: 3.3,
            baselineCost: 5.7,
            estimatedSavings: 2.4,
            usesExportCushion: false,
            exportCushionKwh: 0,
            gridKwh: 22.4,
            coveredThroughDate: '2026-12-09',
        };
        expect(formatCharge1Summary(charge1, nowIso, tz, 'USD')).toContain('Charge about 22 kWh tonight at 8:00 PM (Off-Peak)');
        expect(formatCharge1Summary(charge1, nowIso, tz, 'USD')).toContain('Save about $2.40');

        expect(formatCharge2Summary(charge1, nowIso, tz)).toContain('Next charge planned tonight at 8:00 PM (about 22 kWh, Off-Peak)');
        expect(formatEstimatedBatterySummary('Ioniq 5', {
            estimatedSoc: { socPct: 45, source: 'estimated_drift', confidence: 'estimated', recordedAt: nowIso },
            targetStateOfCharge: 80,
        })).toBe('Ioniq 5 · est. 45% → 80%');

        expect(formatDetectedChargeBanner({
            vehicleJobId: 'c1',
            vehicleName: 'Ioniq 5',
            addedWallKwh: 34,
            estimatedSocPct: 80,
            chargeEndedAt: nowIso,
            candidates: [],
        })).toBe('Detected an estimated 34 kWh charge — update Ioniq 5 to 80%?');

        const summary = {
            hasPlannedCharges: true,
            totalPlannedWallKwh: 50,
            totalEstimatedCost: 5.5,
            totalExportCushionKwh: 20,
            totalGridKwh: 30,
            currencyCode: 'USD',
        };
        expect(formatBillPlannedEvHeadline(summary)).toBe('Next planned charges: about 50 kWh · est. $5.50');
        expect(formatBillPlannedEvFunding(summary)).toBe('About 20 kWh from your export cushion · about 30 kWh at the grid rate.');
    });
});
