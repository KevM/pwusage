import { describe, expect, it } from 'vitest';
import { buildMobileLivePowerContract } from './mobile-dashboard-contract';

describe('buildMobileLivePowerContract', () => {
    const base = {
        siteID: 'site-a',
        live: { solar_power: 1200, load_power: 900, battery_power: -100, grid_power: 200, percentage_charged: 73, timestamp: '2026-09-23T12:00:00Z' },
        now: new Date('2026-09-23T12:01:00Z'),
    };

    it('builds a compact versioned contract scoped to the requested site', () => {
        expect(buildMobileLivePowerContract(base)).toEqual({
            version: 1,
            siteID: 'site-a',
            live: { solarPower: 1200, loadPower: 900, batteryPower: -100, gridPower: 200 },
            stateOfCharge: 73,
            sources: { liveStatusAt: '2026-09-23T12:00:00.000Z', stateOfChargeAt: '2026-09-23T12:00:00.000Z' },
        });
    });

    it('keeps a charge reading at exactly two hours old and hides one a millisecond older', () => {
        const atEdge = buildMobileLivePowerContract({ ...base, now: new Date('2026-09-23T14:00:00Z') });
        expect(atEdge.stateOfCharge).toBe(73);

        const past = buildMobileLivePowerContract({ ...base, now: new Date('2026-09-23T14:00:00.001Z') });
        expect(past.stateOfCharge).toBeNull();
        expect(past.sources.stateOfChargeAt).toBeNull();
        expect(past.sources.liveStatusAt).toBe('2026-09-23T12:00:00.000Z');
    });

    it('hides a charge reading stamped in the future', () => {
        const result = buildMobileLivePowerContract({ ...base, now: new Date('2026-09-23T11:59:00Z') });
        expect(result.stateOfCharge).toBeNull();
        expect(result.sources.stateOfChargeAt).toBeNull();
    });

    it('hides a missing or out-of-range charge', () => {
        for (const percentage_charged of [null, -1, 101, Number.NaN]) {
            const result = buildMobileLivePowerContract({ ...base, live: { ...base.live, percentage_charged } });
            expect(result.stateOfCharge).toBeNull();
            expect(result.sources.stateOfChargeAt).toBeNull();
        }
    });

    it('reports no source times for an undated reading', () => {
        const result = buildMobileLivePowerContract({ ...base, live: { ...base.live, timestamp: 'not a date' } });
        expect(result.stateOfCharge).toBeNull();
        expect(result.sources).toEqual({ liveStatusAt: null, stateOfChargeAt: null });
    });
});
