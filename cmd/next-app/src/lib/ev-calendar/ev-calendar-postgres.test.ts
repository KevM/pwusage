import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { Temporal } from '@js-temporal/polyfill';
import { createActivityTestDatabase, safeActivityTestSocket as safeSocket } from '../battery-hold-activity-test-db';
import { SmartShiftJobsRepo } from '../smart-shift-jobs-repo';
import { locationHash } from './calendar-trips';
import { EvCalendarRepo } from './ev-calendar-repo';
import { CalendarUrlError } from './ics-fetch';
import type { PlannedTrip } from './trip-chainer';
import { VehicleSocRepo } from './vehicle-soc-repo';

const KEY = Buffer.alloc(32, 7).toString('base64');
const TABLES = [
    'SiteCalendarSubscription',
    'SiteCalendarTripForecast',
    'SiteIgnoredLocation',
    'VehicleSocSnapshot',
    'SiteDetectedChargeDismissal',
];

async function applyMigration(pool: Pool, suffix: string): Promise<void> {
    const file = (await readdir('db-migrations')).find(name => name.endsWith(suffix));
    if (!file) throw new Error(`${suffix} migration missing`);
    const sql = await readFile(`db-migrations/${file}`, 'utf8');
    await pool.query(sql);
    await pool.query(sql); // idempotent
}

function planned(eventUidHash: string, overrides: Partial<PlannedTrip> = {}): PlannedTrip {
    const start = overrides.start ?? Temporal.ZonedDateTime.from('2026-12-08T09:00:00-08:00[America/Los_Angeles]');
    const end = overrides.end ?? start.add({ hours: 1 });
    return {
        subscriptionId: 'from-sync', vehicleJobId: 'ioniq', eventUidHash, localDate: '2026-12-08',
        start, end, departAt: overrides.departAt ?? start, returnAt: overrides.returnAt ?? end,
        displayTitle: 'Soccer', locationHash: 'loc-hash', distanceMiles: 12.5, estimatedWallKwh: 3.97,
        returnWallKwh: null,
        chainedFromPrevious: false, excluded: false, skipReason: null, ...overrides,
    };
}

describe.skipIf(!safeSocket)('EV calendar storage (isolated PostgreSQL)', () => {
    let pool: Pool;
    let repo: EvCalendarRepo;
    /** Replaces one calendar's trips against the site's current basis, as a sync would. */
    const replace = async (siteId: string, subscriptionId: string, trips: PlannedTrip[] | null) =>
        (await repo.replaceSiteTripForecasts(siteId, await repo.forecastBasis(siteId), [{ subscriptionId, trips }]))?.get(subscriptionId) ?? [];
    let soc: VehicleSocRepo;
    const savedKeys = process.env.TOKEN_ENCRYPTION_KEYS;

    beforeAll(async () => {
        process.env.TOKEN_ENCRYPTION_KEYS = `k1:${KEY}`;
        pool = await createActivityTestDatabase('ev_calendar');
        await pool.query(`
            ALTER TABLE "User" ADD COLUMN IF NOT EXISTS email text;
            ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'America/Los_Angeles';
            CREATE TABLE IF NOT EXISTS "SiteMember" (
              site_id text NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
              user_id text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
              PRIMARY KEY (site_id, user_id)
            );
            CREATE TABLE "SiteSolarLayout" (site_id text PRIMARY KEY REFERENCES "Site"(id) ON DELETE CASCADE,
              latitude double precision, longitude double precision);
            INSERT INTO "User" (id, email) VALUES ('u1', 'owner@example.com'), ('u2', 'other@example.com');
            INSERT INTO "Site" (id, user_id) VALUES ('s1', 'u1'), ('s2', 'u2');
            INSERT INTO "SiteMember" (site_id, user_id) VALUES ('s1', 'u1'), ('s2', 'u2');
        `);
        await applyMigration(pool, '_add_site_load_profile.sql');
        await applyMigration(pool, '_add_calendar_ev_forecast.sql');
        await applyMigration(pool, '_add_ev_detected_charge_dismissal.sql');
        await applyMigration(pool, '_add_trip_travel_boundaries.sql');
        await applyMigration(pool, '_add_vehicle_soc_unclamped.sql');
        await applyMigration(pool, '_add_trip_return_wall_kwh.sql');
        await applyMigration(pool, '_add_trip_chain_override.sql');
        await applyMigration(pool, '_add_processed_calendar_trips.sql');
        repo = new EvCalendarRepo(pool);
        soc = new VehicleSocRepo(pool);
    });

    afterAll(async () => {
        process.env.TOKEN_ENCRYPTION_KEYS = savedKeys;
        await pool?.end();
    });

    beforeEach(async () => {
        await pool.query('TRUNCATE "SiteCalendarSubscription", "SiteIgnoredLocation", "VehicleSocSnapshot", "SiteProcessedCalendarTrip", "SiteLoadProfile" CASCADE');
        await pool.query(`
            INSERT INTO "SiteLoadProfile" (id, site_id, name, kind, energy_kwh, duration_hours, car_settings)
            VALUES ('ioniq', 's1', 'Ioniq 5', 'car', 30, 4, '{"capacityKwh":77}'),
                   ('m3', 's1', 'Model 3', 'car', 30, 4, '{"capacityKwh":60}'),
                   ('dishes', 's1', 'Dishes', 'appliance', 5, 2, NULL)
        `);
    });

    it('enables RLS and grants only service_role on every new table', async () => {
        for (const table of TABLES) {
            const rls = await pool.query<{ rowsecurity: boolean }>(
                `SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = $1`, [table]);
            expect(rls.rows[0]?.rowsecurity, table).toBe(true);
            const grants = await pool.query<{ grantee: string }>(
                `SELECT DISTINCT grantee FROM information_schema.role_table_grants
                 WHERE table_schema = 'public' AND table_name = $1 AND grantee IN ('anon', 'authenticated', 'service_role')`, [table]);
            expect(grants.rows.map(r => r.grantee), table).toEqual(['service_role']);
        }
    });

    it('stores the .ics URL encrypted and only decrypts it for sync', async () => {
        const created = await repo.createSubscription('s1', {
            url: 'webcal://calendar.example.com/private-abc123/basic.ics', label: ' Family ', createdByUserId: 'u1',
        });
        expect(created).toMatchObject({ siteId: 's1', label: 'Family', urlHost: 'calendar.example.com', taggedOnly: false, maxRoundTripMiles: 300 });
        expect(JSON.stringify(created)).not.toContain('private-abc123');

        const raw = await pool.query<{ encrypted_url: string }>('SELECT encrypted_url FROM "SiteCalendarSubscription"');
        expect(raw.rows[0].encrypted_url).toMatch(/^enc:v1:k1:/);
        expect(raw.rows[0].encrypted_url).not.toContain('private-abc123');

        const forSync = await repo.listSubscriptionsForSync('s1');
        expect(forSync.map(s => s.url)).toEqual(['https://calendar.example.com/private-abc123/basic.ics']);
        expect(await repo.listSubscriptionsForSync('s2')).toEqual([]);
        expect(JSON.stringify(await repo.listSubscriptions('s1'))).not.toContain('private-abc123');

        // A ciphertext moved onto another row no longer decrypts.
        const other = await repo.createSubscription('s1', { url: 'https://b.example/x.ics', label: 'Work', createdByUserId: 'u1' });
        await pool.query('UPDATE "SiteCalendarSubscription" SET encrypted_url = $1 WHERE id = $2', [raw.rows[0].encrypted_url, other.id]);
        await expect(repo.listSubscriptionsForSync('s1')).rejects.toThrow();
    });

    it('rejects unusable links and labels before storing anything', async () => {
        await expect(repo.createSubscription('s1', { url: 'http://x.example/a.ics', label: 'x', createdByUserId: 'u1' }))
            .rejects.toBeInstanceOf(CalendarUrlError);
        await expect(repo.createSubscription('s1', { url: 'https://10.0.0.1/a.ics', label: 'x', createdByUserId: 'u1' }))
            .rejects.toBeInstanceOf(CalendarUrlError);
        await expect(repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: ' ', createdByUserId: 'u1' }))
            .rejects.toThrow('Calendar name');
        expect(await repo.listSubscriptions('s1')).toEqual([]);
    });

    it('updates settings and records fetches, keeping validators on 304', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1' });
        expect(await repo.updateSubscription('s1', id, { taggedOnly: true, maxRoundTripMiles: 120 }))
            .toMatchObject({ taggedOnly: true, maxRoundTripMiles: 120, label: 'Family' });
        expect(await repo.updateSubscription('s2', id, { label: 'Nope' })).toBeNull();

        const fetchedAt = new Date('2026-12-07T18:00:00Z');
        await repo.recordFetch(id, { status: 'ok', fetchedAt, parsedAt: fetchedAt, etag: '"v1"', lastModified: 'Mon' });
        await repo.recordFetch(id, { status: 'not_modified', fetchedAt: new Date('2026-12-07T19:00:00Z') });
        const [sync] = await repo.listSubscriptionsForSync('s1');
        expect(sync).toMatchObject({
            etag: '"v1"', lastModified: 'Mon', lastStatus: 'not_modified',
            lastParsedAt: '2026-12-07T18:00:00.000Z', lastFetchedAt: '2026-12-07T19:00:00.000Z',
        });
    });

    it('reads the site zone and home location from solar setup', async () => {
        expect(await repo.getSiteContext('s1')).toEqual({
            timeZone: 'America/Los_Angeles', home: null, memberEmails: ['owner@example.com'],
        });
        await pool.query(`INSERT INTO "SiteSolarLayout" (site_id, latitude, longitude) VALUES ('s1', 37.44, -122.14)`);
        expect(await repo.getSiteContext('s1')).toEqual({
            timeZone: 'America/Los_Angeles', home: { latitude: 37.44, longitude: -122.14 }, memberEmails: ['owner@example.com'],
        });
        expect(await repo.getSiteContext('missing')).toBeNull();
    });

    it('replaces a forecast, keeps user exclusions, and drops trips for non-car or missing jobs', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1' });
        const first = await replace('s1', id, [
            planned('e1'),
            planned('e2', { vehicleJobId: 'm3', distanceMiles: null, estimatedWallKwh: null, skipReason: 'over_driving_limit' }),
            planned('e3', { vehicleJobId: 'dishes' }),
            planned('e4', { vehicleJobId: 'gone' }),
        ]);
        expect(first.map(t => [t.eventUidHash, t.vehicleJobId, t.date, t.distanceMiles, t.skipReason])).toEqual([
            ['e1', 'ioniq', '2026-12-08', 12.5, null],
            ['e2', 'm3', '2026-12-08', null, 'over_driving_limit'],
        ]);
        expect(first[0].startAt).toBe('2026-12-08T17:00:00.000Z');

        const before = await repo.forecastBasis('s1');
        const e1 = first.find(t => t.eventUidHash === 'e1')!;
        expect(await repo.setTripExcluded('s1', e1.id, true)).toBe(true);
        expect(await repo.setTripExcluded('s2', e1.id, true)).toBe(false);
        expect((await repo.forecastBasis('s1')).excludedKeys).toEqual(new Set(['e1:ioniq']));

        // A plan made before the exclusion is refused, and nothing changes.
        expect(await repo.replaceSiteTripForecasts('s1', before, [{ subscriptionId: id, trips: [planned('e5')] }])).toBeNull();
        expect((await repo.listTripForecasts('s1')).map(t => t.eventUidHash)).toEqual(['e1', 'e2']);

        const second = await replace('s1', id, [
            planned('e1', { excluded: true, distanceMiles: null, estimatedWallKwh: null }),
            planned('e5'),
        ]);
        expect(second.map(t => [t.eventUidHash, t.excluded, t.distanceMiles])).toEqual([
            ['e1', true, null],
            ['e5', false, 12.5],
        ]);
        expect((await repo.listTripForecasts('s1', '2026-12-09'))).toEqual([]);

        // A calendar that failed to load loses its planned trips but keeps its exclusions.
        expect((await replace('s1', id, null)).map(t => [t.eventUidHash, t.excluded])).toEqual([['e1', true]]);
        // Another site's subscription id is never written through.
        expect(await repo.replaceSiteTripForecasts('s2', await repo.forecastBasis('s2'), [{ subscriptionId: id, trips: [planned('x')] }]))
            .toEqual(new Map());
    });

    it('refuses a plan made before a place was ignored or un-ignored', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1' });
        const before = await repo.forecastBasis('s1');
        const gym = await repo.addIgnoredLocation('s1', 'Gym', 'Gym');
        expect(await repo.replaceSiteTripForecasts('s1', before, [{ subscriptionId: id, trips: [planned('e1')] }])).toBeNull();
        const withGym = await repo.forecastBasis('s1');
        await repo.removeIgnoredLocation('s1', gym.id);
        expect(await repo.replaceSiteTripForecasts('s1', withGym, [{ subscriptionId: id, trips: [planned('e1')] }])).toBeNull();
    });

    it('records the fetch with the trips, and any plan edit makes every calendar re-read and re-plan', async () => {
        const a = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'A', createdByUserId: 'u1' });
        const b = await repo.createSubscription('s1', { url: 'https://x.example/b.ics', label: 'B', createdByUserId: 'u1' });
        const fetchedAt = new Date('2026-12-07T18:00:00Z');
        const fetch = { status: 'ok' as const, fetchedAt, parsedAt: fetchedAt, etag: '"v1"', lastModified: null };
        const parsed = async () => (await repo.listSubscriptionsForSync('s1')).map(s => [s.label, s.lastParsedAt]);
        const syncBoth = async () => {
            const stored = await repo.replaceSiteTripForecasts('s1', await repo.forecastBasis('s1'), [
                { subscriptionId: a.id, trips: [planned('a1')], fetch },
                { subscriptionId: b.id, trips: [planned('b1')], fetch },
            ]);
            expect(stored).not.toBeNull();
            expect(await parsed()).toEqual([['A', '2026-12-07T18:00:00.000Z'], ['B', '2026-12-07T18:00:00.000Z']]);
        };

        await syncBoth();
        const [a1] = await repo.listTripForecasts('s1');
        await repo.setTripExcluded('s1', a1.id, true);
        expect(await parsed()).toEqual([['A', null], ['B', null]]);

        await syncBoth();
        await repo.addIgnoredLocation('s1', 'Gym', 'Gym');
        expect(await parsed()).toEqual([['A', null], ['B', null]]);

        await syncBoth();
        const settingsBasis = await repo.forecastBasis('s1');
        await repo.updateSubscription('s1', b.id, { maxRoundTripMiles: 50 });
        expect(await parsed()).toEqual([['A', null], ['B', null]]);
        // A plan made with the old settings is refused.
        expect(await repo.replaceSiteTripForecasts('s1', settingsBasis, [{ subscriptionId: a.id, trips: [], fetch }])).toBeNull();

        await syncBoth();
        const deleteBasis = await repo.forecastBasis('s1');
        await repo.deleteSubscription('s1', b.id);
        // A's trips may have been chained through B's stops.
        expect(await parsed()).toEqual([['A', null]]);
        expect(await repo.replaceSiteTripForecasts('s1', deleteBasis, [{ subscriptionId: a.id, trips: [], fetch }])).toBeNull();
    });

    it('makes exclusions wait for an in-flight forecast replacement', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1' });
        const [trip] = await replace('s1', id, [planned('e1')]);
        const sync = await pool.connect();
        try {
            await sync.query('BEGIN');
            await sync.query('SELECT id FROM "SiteCalendarSubscription" WHERE site_id = $1 FOR UPDATE', ['s1']);
            let done = false;
            const exclusion = repo.setTripExcluded('s1', trip.id, true).then(result => { done = true; return result; });
            await new Promise(resolve => setTimeout(resolve, 150));
            expect(done).toBe(false);
            await sync.query('COMMIT');
            expect(await exclusion).toBe(true);
        } finally {
            sync.release();
        }
    });

    it('caps display titles at 60 characters in the schema', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1' });
        await expect(replace('s1', id, [planned('long', { displayTitle: 'x'.repeat(61) })])).rejects.toThrow();
    });

    it('ignores places by salted hash, from raw text or from a trip', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1' });
        const office = await repo.addIgnoredLocation('s1', '1 Office Park, Suite 2', 'Office');
        await repo.addIgnoredLocation('s1', '1 office park suite 2', 'Work');
        expect(await repo.listIgnoredLocations('s1')).toEqual([{ id: office.id, label: 'Work', createdAt: office.createdAt }]);
        expect((await repo.forecastBasis('s1')).ignoredLocationHashes).toEqual(new Set([locationHash('s1', '1 Office Park, Suite 2')]));
        const stored = await pool.query('SELECT * FROM "SiteIgnoredLocation"');
        expect(JSON.stringify(stored.rows)).not.toMatch(/office park/i);

        const [trip] = await replace('s1', id, [planned('e1', { locationHash: 'trip-loc' })]);
        expect(await repo.ignoreTripLocation('s1', trip.id, 'Gym')).toMatchObject({ label: 'Gym' });
        expect(await repo.ignoreTripLocation('s2', trip.id, 'Gym')).toBeNull();
        expect((await repo.forecastBasis('s1')).ignoredLocationHashes.has('trip-loc')).toBe(true);
        expect(await repo.removeIgnoredLocation('s1', office.id)).toBe(true);
        expect(await repo.listIgnoredLocations('s1')).toHaveLength(1);
    });

    it('cascades: deleting a subscription drops its trips, deleting a car job drops its trips and charge history', async () => {
        const a = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'A', createdByUserId: 'u1' });
        const b = await repo.createSubscription('s1', { url: 'https://x.example/b.ics', label: 'B', createdByUserId: 'u1' });
        await replace('s1', a.id, [planned('a1'), planned('a2', { vehicleJobId: 'm3' })]);
        await replace('s1', b.id, [planned('b1')]);
        await soc.record('s1', 'm3', { socPct: 55, source: 'manual', confidence: 'anchored', recordedAt: new Date() });

        expect(await repo.deleteSubscription('s2', a.id)).toBe(false);
        expect(await repo.deleteSubscription('s1', a.id)).toBe(true);
        expect((await repo.listTripForecasts('s1')).map(t => t.eventUidHash)).toEqual(['b1']);

        await new SmartShiftJobsRepo(pool).delete('s1', 'm3');
        expect(await soc.latest('s1', 'm3')).toBeNull();
        await pool.query(`DELETE FROM "Site" WHERE id = 's1'`);
        for (const table of TABLES) {
            expect(Number((await pool.query(`SELECT count(*) FROM "${table}"`)).rows[0].count), table).toBe(0);
        }
        await pool.query(`INSERT INTO "Site" (id, user_id) VALUES ('s1', 'u1')`);
    });

    it('records charge snapshots for car jobs only and returns the latest', async () => {
        expect(await soc.record('s1', 'dishes', { socPct: 50, source: 'manual', confidence: 'anchored', recordedAt: new Date() })).toBeNull();
        expect(await soc.record('s2', 'ioniq', { socPct: 50, source: 'manual', confidence: 'anchored', recordedAt: new Date() })).toBeNull();
        await expect(soc.record('s1', 'ioniq', { socPct: 101, source: 'manual', confidence: 'anchored', recordedAt: new Date() }))
            .rejects.toThrow('between 0% and 100%');

        await soc.record('s1', 'ioniq', { socPct: 80, source: 'manual', confidence: 'anchored', recordedAt: new Date('2026-12-01T00:00:00Z') });
        await soc.record('s1', 'ioniq', { socPct: 62, source: 'wican_webhook', confidence: 'measured', recordedAt: new Date('2026-12-06T00:00:00Z') });
        await soc.record('s1', 'ioniq', { socPct: 70, source: 'estimated_drift', confidence: 'estimated', recordedAt: new Date('2026-12-03T00:00:00Z') });
        expect(await soc.latest('s1', 'ioniq')).toMatchObject({ socPct: 62, source: 'wican_webhook', confidence: 'measured', recordedAt: '2026-12-06T00:00:00.000Z' });

        expect(await soc.prune('s1', new Date('2026-12-10T00:00:00Z'))).toBe(2);
        expect(await soc.latest('s1', 'ioniq')).toMatchObject({ socPct: 62 });
    });

    it('keeps saved driving fields when an older client re-sends only the charge fields', async () => {
        const jobs = new SmartShiftJobsRepo(pool);
        await jobs.update('s1', 'ioniq', {
            carSettings: {
                capacityKwh: 77, initialStateOfCharge: 40, targetStateOfCharge: 80, chargingLevel: 'level2',
                efficiencyMiPerKwh: 3.4, calendarTags: ['#Ioniq5'], isDefaultCalendarCar: true,
            },
        });
        const updated = await jobs.update('s1', 'ioniq', {
            carSettings: { capacityKwh: 77, initialStateOfCharge: 50, targetStateOfCharge: 80, chargingLevel: 'level2' },
        });
        expect(updated.carSettings).toEqual({
            capacityKwh: 77, initialStateOfCharge: 50, targetStateOfCharge: 80, chargingLevel: 'level2',
            efficiencyMiPerKwh: 3.4, calendarTags: ['ioniq5'], isDefaultCalendarCar: true,
        });
        const quick = await jobs.update('s1', 'ioniq', { quickEditCarCharge: { current: 60 } });
        expect(quick.carSettings).toMatchObject({ initialStateOfCharge: 60, calendarTags: ['ioniq5'] });
        expect((await jobs.list('s1')).map(job => job.id)).toEqual(['ioniq', 'm3', 'dishes']);
    });

    it('folds finished trips into VehicleSocSnapshot and prunes them in one transaction', async () => {
        const sub = await repo.createSubscription('s1', {
            url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1',
        });
        const anchorAt = new Date('2026-12-07T08:00:00Z');
        await soc.record('s1', 'ioniq', {
            socPct: 80, source: 'manual', confidence: 'anchored', recordedAt: anchorAt,
        });

        // One finished trip (ended 10:00Z) and one upcoming trip (ends 20:00Z)
        const finishedStart = Temporal.ZonedDateTime.from('2026-12-07T09:00:00Z[UTC]');
        const futureStart = Temporal.ZonedDateTime.from('2026-12-07T19:00:00Z[UTC]');
        const now = new Date('2026-12-07T12:00:00Z');
        const pruneCars = [{
            jobId: 'ioniq',
            capacityKwh: 77,
            initialStateOfCharge: 80,
            driving: {
                efficiencyMiPerKwh: 3.5,
                chargingEfficiency: 0.9,
                calendarTags: [],
                isDefaultCalendarCar: true,
                comfortFloorPct: 20,
                dailyBaselineMiles: 0,
            },
        }];

        await repo.replaceSiteTripForecasts(
            's1',
            await repo.forecastBasis('s1'),
            [{
                subscriptionId: sub.id,
                trips: [
                    planned('finished-1', {
                        localDate: '2026-12-07',
                        start: finishedStart,
                        end: finishedStart.add({ hours: 1 }),
                        estimatedWallKwh: 10, // 9 kWh battery = 11.69% of 77 kWh -> ~68.31%
                    }),
                    planned('future-1', {
                        localDate: '2026-12-07',
                        start: futureStart,
                        end: futureStart.add({ hours: 1 }),
                        estimatedWallKwh: 5,
                    }),
                ],
            }],
            { now, cars: pruneCars },
        );

        // Finished row was never kept in SiteCalendarTripForecast; only future row remains.
        const remaining = await repo.listTripForecasts('s1');
        expect(remaining.map(t => t.eventUidHash)).toEqual(['future-1']);

        // Latest SoC reflects the deducted drive!
        const latest = await soc.latest('s1', 'ioniq');
        expect(latest?.source).toBe('estimated_drift');
        expect(latest?.confidence).toBe('estimated');
        expect(latest?.socPct).toBeCloseTo(68.31, 1);

        // When time advances past future-1 and a 304 Not Modified prune runs, it folds & deletes future-1 too.
        const later = new Date('2026-12-07T22:00:00Z');
        const prunedCount = await repo.pruneFinishedTrips('s1', later, pruneCars);
        expect(prunedCount).toBe(1);
        expect(await repo.listTripForecasts('s1')).toEqual([]);
        const afterSecond = await soc.latest('s1', 'ioniq');
        expect(afterSecond?.socPct).toBeCloseTo(62.47, 1);
    });

    it('records and retrieves detected charge dismissals per site', async () => {
        expect(await soc.getDismissedChargeEndedAt('s1')).toBeNull();
        const t1 = new Date('2026-12-07T10:00:00Z');
        await soc.dismissDetectedCharge('s1', t1);
        expect((await soc.getDismissedChargeEndedAt('s1'))?.toISOString()).toBe(t1.toISOString());
        const t0 = new Date('2026-12-07T08:00:00Z');
        await soc.dismissDetectedCharge('s1', t0);
        // GREATEST keeps the newer dismissal
        expect((await soc.getDismissedChargeEndedAt('s1'))?.toISOString()).toBe(t1.toISOString());
    });
});
