import { describe, expect, it } from 'vitest';
import { storedLiveReading, STORED_LIVE_MAX_AGE_MS } from './live-page-data';

const now = new Date('2026-10-07T15:00:00Z');

describe('storedLiveReading', () => {
    const latest = { timestamp: new Date('2026-10-07T14:55:00Z'), batterySoc: 55, batteryPower: 0, solarPower: 0, gridPower: 0, loadPower: 0 };
    const status = (iso: string) => ({ solar_power: 1000, percentage_charged: 80, battery_power: 0, load_power: 500, grid_power: 0, timestamp: iso });

    it('uses a recent stored live status with its own timestamp', () => {
        const reading = storedLiveReading({ live_status_cache: status('2026-10-07T14:58:00Z'), last_live_refresh_at: +now }, latest, now);
        expect(reading.liveStatus?.percentage_charged).toBe(80);
        expect(reading.asOf).toEqual(new Date('2026-10-07T14:58:00Z'));
    });

    it('does not present an old stored charge as current', () => {
        const old = new Date(+now - STORED_LIVE_MAX_AGE_MS - 1000).toISOString();
        const reading = storedLiveReading({ live_status_cache: status(old) }, latest, now);
        expect(reading.liveStatus).toBeNull();
        expect(reading.asOf).toEqual(latest.timestamp);
    });

    it('with nothing stored, has no reading', () => {
        expect(storedLiveReading({ live_status_cache: null }, null, now)).toEqual({ liveStatus: null, asOf: null });
    });
});
