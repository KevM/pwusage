import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { pool as defaultPool } from '../db';
import { decryptSecret, encryptSecret } from '../token-crypto';
import { calendarUrlContext } from './calendar-secret-backfill';
import { locationHash } from './calendar-trips';
import { normalizeCalendarUrl } from './ics-fetch';
import type { LatLng, PlannedTrip, TripSkipReason } from './trip-chainer';

// Storage for calendar subscriptions, the short-lived trip forecast and the ignore list.
// The .ics URL is a bearer secret: it is encrypted with its row id as AAD and only
// `listSubscriptionsForSync` ever decrypts it. Nothing here stores Apple Maps data.

export const MAXIMUM_CALENDAR_LABEL_LENGTH = 80;
export const MAXIMUM_IGNORED_LOCATION_LABEL_LENGTH = 60;
export const DEFAULT_MAX_ROUND_TRIP_MILES = 300;
export const MAXIMUM_ROUND_TRIP_MILES = 2000;

export class EvCalendarValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'EvCalendarValidationError';
    }
}


export interface CalendarSubscription {
    id: string;
    siteId: string;
    label: string;
    /** Host only, for display; the full URL is never returned. */
    urlHost: string;
    taggedOnly: boolean;
    maxRoundTripMiles: number;
    lastFetchedAt: string | null;
    lastParsedAt: string | null;
    lastStatus: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface CalendarSubscriptionForSync extends CalendarSubscription {
    url: string;
    etag: string | null;
    lastModified: string | null;
}

export interface CreateCalendarSubscriptionInput {
    url: string;
    label: string;
    taggedOnly?: boolean;
    maxRoundTripMiles?: number;
    createdByUserId: string | null;
}

export interface UpdateCalendarSubscriptionInput {
    label?: string;
    taggedOnly?: boolean;
    maxRoundTripMiles?: number;
}

export interface TripForecast {
    id: number;
    subscriptionId: string;
    vehicleJobId: string;
    eventUidHash: string;
    /** Site-local `YYYY-MM-DD`. */
    date: string;
    startAt: string;
    endAt: string;
    displayTitle: string;
    distanceMiles: number | null;
    estimatedWallKwh: number | null;
    chainedFromPrevious: boolean;
    excluded: boolean;
    skipReason: TripSkipReason | null;
}

export interface IgnoredLocation {
    id: number;
    label: string;
    createdAt: string;
}

export interface SiteCalendarContext {
    timeZone: string;
    /** From the site's solar setup; null until the owner sets a location. */
    home: LatLng | null;
}

export interface CalendarFetchRecord {
    status: string;
    fetchedAt: Date;
    /** Set when the body was parsed; leave undefined on 304 or failure. */
    parsedAt?: Date;
    /** Undefined keeps the stored validators. */
    etag?: string | null;
    lastModified?: string | null;
}

interface RawSubscriptionRow {
    id: string;
    site_id: string;
    label: string;
    url_host: string;
    encrypted_url: string;
    tagged_only: boolean;
    max_round_trip_miles: number | string;
    etag: string | null;
    last_modified: string | null;
    last_fetched_at: Date | null;
    last_parsed_at: Date | null;
    last_status: string | null;
    created_at: Date;
    updated_at: Date;
}

interface RawTripRow {
    id: string | number;
    subscription_id: string;
    vehicle_job_id: string;
    event_uid_hash: string;
    trip_date: string;
    start_at: Date;
    end_at: Date;
    display_title: string;
    distance_miles: number | string | null;
    estimated_wall_kwh: number | string | null;
    chained_from_previous: boolean;
    excluded: boolean;
    skip_reason: TripSkipReason | null;
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);
const numberOrNull = (value: number | string | null) => (value === null ? null : Number(value));

function mapSubscription(row: RawSubscriptionRow): CalendarSubscription {
    return {
        id: row.id,
        siteId: row.site_id,
        label: row.label,
        urlHost: row.url_host,
        taggedOnly: row.tagged_only,
        maxRoundTripMiles: Number(row.max_round_trip_miles),
        lastFetchedAt: iso(row.last_fetched_at),
        lastParsedAt: iso(row.last_parsed_at),
        lastStatus: row.last_status,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
    };
}

function mapTrip(row: RawTripRow): TripForecast {
    return {
        id: Number(row.id),
        subscriptionId: row.subscription_id,
        vehicleJobId: row.vehicle_job_id,
        eventUidHash: row.event_uid_hash,
        date: row.trip_date,
        startAt: row.start_at.toISOString(),
        endAt: row.end_at.toISOString(),
        displayTitle: row.display_title,
        distanceMiles: numberOrNull(row.distance_miles),
        estimatedWallKwh: numberOrNull(row.estimated_wall_kwh),
        chainedFromPrevious: row.chained_from_previous,
        excluded: row.excluded,
        skipReason: row.skip_reason,
    };
}

function validateLabel(value: unknown, max: number, what: string): string {
    if (typeof value !== 'string') throw new EvCalendarValidationError(`Enter a ${what}.`);
    const label = value.trim();
    if (label.length === 0 || label.length > max) {
        throw new EvCalendarValidationError(`${what[0].toUpperCase()}${what.slice(1)} must be 1 to ${max} characters.`);
    }
    return label;
}

function validateMaxRoundTrip(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > MAXIMUM_ROUND_TRIP_MILES) {
        throw new EvCalendarValidationError(`Driving limit must be between 1 and ${MAXIMUM_ROUND_TRIP_MILES} miles.`);
    }
    return value;
}

const SUBSCRIPTION_COLUMNS = `id, site_id, label, url_host, encrypted_url, tagged_only, max_round_trip_miles,
    etag, last_modified, last_fetched_at, last_parsed_at, last_status, created_at, updated_at`;
const TRIP_COLUMNS = `id, subscription_id, vehicle_job_id, event_uid_hash, to_char(trip_date, 'YYYY-MM-DD') AS trip_date,
    start_at, end_at, display_title, distance_miles, estimated_wall_kwh, chained_from_previous, excluded, skip_reason`;

export interface SiteForecastBasis {
    /** `${eventUidHash}:${vehicleJobId}` of every trip the user excluded on the site. */
    excludedKeys: ReadonlySet<string>;
    ignoredLocationHashes: ReadonlySet<string>;
    /** The site's calendars and their settings revision (`id:updated_at`, sorted). */
    calendars: string;
}

type Queryable = Pick<Pool, 'query'> | PoolClient;

async function readForecastBasis(db: Queryable, siteId: string): Promise<SiteForecastBasis> {
    const excluded = await db.query<{ event_uid_hash: string; vehicle_job_id: string }>(
        'SELECT event_uid_hash, vehicle_job_id FROM "SiteCalendarTripForecast" WHERE site_id = $1 AND excluded',
        [siteId],
    );
    const ignored = await db.query<{ normalized_location_hash: string }>(
        'SELECT normalized_location_hash FROM "SiteIgnoredLocation" WHERE site_id = $1',
        [siteId],
    );
    const calendars = await db.query<{ revision: string }>(
        `SELECT id || ':' || to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS revision
         FROM "SiteCalendarSubscription" WHERE site_id = $1 ORDER BY id`,
        [siteId],
    );
    return {
        excludedKeys: new Set(excluded.rows.map(r => `${r.event_uid_hash}:${r.vehicle_job_id}`)),
        ignoredLocationHashes: new Set(ignored.rows.map(r => r.normalized_location_hash)),
        calendars: calendars.rows.map(r => r.revision).join(','),
    };
}

/** Records one fetch. `parsedAt` and validators are only written when given (304s keep them). */
async function writeFetchRecord(db: Queryable, subscriptionId: string, record: CalendarFetchRecord): Promise<void> {
    await db.query(
        `UPDATE "SiteCalendarSubscription"
         SET last_status = $2,
             last_fetched_at = $3,
             last_parsed_at = COALESCE($4, last_parsed_at),
             etag = CASE WHEN $5 THEN $6 ELSE etag END,
             last_modified = CASE WHEN $7 THEN $8 ELSE last_modified END
         WHERE id = $1`,
        [
            subscriptionId, record.status, record.fetchedAt, record.parsedAt ?? null,
            record.etag !== undefined, record.etag ?? null,
            record.lastModified !== undefined, record.lastModified ?? null,
        ],
    );
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every(value => b.has(value));

/** Inserts planned trips; trips for a non-car or deleted job are dropped rather than failing the batch. */
async function insertTrips(client: PoolClient, siteId: string, subscriptionId: string, trips: readonly PlannedTrip[]): Promise<void> {
    if (trips.length === 0) return;
    const json = trips.map(trip => ({
        vehicle_job_id: trip.vehicleJobId,
        event_uid_hash: trip.eventUidHash,
        trip_date: trip.localDate,
        start_at: trip.start.toInstant().toString(),
        end_at: trip.end.toInstant().toString(),
        display_title: trip.displayTitle,
        location_hash: trip.locationHash,
        distance_miles: trip.distanceMiles,
        estimated_wall_kwh: trip.estimatedWallKwh,
        chained_from_previous: trip.chainedFromPrevious,
        excluded: trip.excluded,
        skip_reason: trip.skipReason,
    }));
    await client.query(
        `INSERT INTO "SiteCalendarTripForecast" (
           site_id, subscription_id, vehicle_job_id, event_uid_hash, trip_date, start_at, end_at,
           display_title, location_hash, distance_miles, estimated_wall_kwh, chained_from_previous,
           excluded, skip_reason)
         SELECT $1, $2, t.vehicle_job_id, t.event_uid_hash, t.trip_date, t.start_at, t.end_at,
           t.display_title, t.location_hash, t.distance_miles, t.estimated_wall_kwh,
           t.chained_from_previous, t.excluded, t.skip_reason
         FROM jsonb_to_recordset($3::jsonb) AS t(
           vehicle_job_id text, event_uid_hash text, trip_date date, start_at timestamptz,
           end_at timestamptz, display_title text, location_hash text, distance_miles double precision,
           estimated_wall_kwh double precision, chained_from_previous boolean, excluded boolean,
           skip_reason text)
         WHERE EXISTS (
           SELECT 1 FROM "SiteLoadProfile" p
           WHERE p.site_id = $1 AND p.id = t.vehicle_job_id AND p.kind = 'car')
         ON CONFLICT (site_id, event_uid_hash, vehicle_job_id) DO NOTHING`,
        [siteId, subscriptionId, JSON.stringify(json)],
    );
}

export class EvCalendarRepo {
    constructor(private readonly db: Pool = defaultPool) {}

    /** Validates and stores a new subscription; throws CalendarUrlError for an unusable link. */
    async createSubscription(siteId: string, input: CreateCalendarSubscriptionInput): Promise<CalendarSubscription> {
        const url = normalizeCalendarUrl(input.url);
        const label = validateLabel(input.label, MAXIMUM_CALENDAR_LABEL_LENGTH, 'calendar name');
        const maxRoundTripMiles = validateMaxRoundTrip(input.maxRoundTripMiles ?? DEFAULT_MAX_ROUND_TRIP_MILES);
        const id = randomUUID();
        const res = await this.db.query<RawSubscriptionRow>(
            `INSERT INTO "SiteCalendarSubscription"
               (id, site_id, created_by_user_id, label, encrypted_url, url_host, tagged_only, max_round_trip_miles)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING ${SUBSCRIPTION_COLUMNS}`,
            [id, siteId, input.createdByUserId, label, encryptSecret(url.href, calendarUrlContext(id)), url.hostname,
                input.taggedOnly ?? false, maxRoundTripMiles],
        );
        return mapSubscription(res.rows[0]);
    }

    async listSubscriptions(siteId: string): Promise<CalendarSubscription[]> {
        const res = await this.db.query<RawSubscriptionRow>(
            `SELECT ${SUBSCRIPTION_COLUMNS} FROM "SiteCalendarSubscription" WHERE site_id = $1 ORDER BY created_at, id`,
            [siteId],
        );
        return res.rows.map(mapSubscription);
    }

    /**
     * The site's subscriptions with decrypted URLs and validators: the only read that decrypts,
     * for the server-side sync and never for a response. Throws if a row's ciphertext was tampered with.
     */
    async listSubscriptionsForSync(siteId: string): Promise<CalendarSubscriptionForSync[]> {
        const res = await this.db.query<RawSubscriptionRow>(
            `SELECT ${SUBSCRIPTION_COLUMNS} FROM "SiteCalendarSubscription" WHERE site_id = $1 ORDER BY created_at, id`,
            [siteId],
        );
        return res.rows.map(row => ({
            ...mapSubscription(row),
            url: decryptSecret(row.encrypted_url, calendarUrlContext(row.id)),
            etag: row.etag,
            lastModified: row.last_modified,
        }));
    }

    async updateSubscription(
        siteId: string,
        subscriptionId: string,
        patch: UpdateCalendarSubscriptionInput,
    ): Promise<CalendarSubscription | null> {
        const label = patch.label === undefined ? null : validateLabel(patch.label, MAXIMUM_CALENDAR_LABEL_LENGTH, 'calendar name');
        const maxRoundTripMiles = patch.maxRoundTripMiles === undefined ? null : validateMaxRoundTrip(patch.maxRoundTripMiles);
        // Settings change the plan (tags, driving limit), so the edit replans the site.
        return this.withSiteEditLock(siteId, async client => {
            const res = await client.query<RawSubscriptionRow>(
                `UPDATE "SiteCalendarSubscription"
                 SET label = COALESCE($3, label),
                     tagged_only = COALESCE($4, tagged_only),
                     max_round_trip_miles = COALESCE($5, max_round_trip_miles),
                     updated_at = clock_timestamp()
                 WHERE site_id = $1 AND id = $2
                 RETURNING ${SUBSCRIPTION_COLUMNS}`,
                [siteId, subscriptionId, label, patch.taggedOnly ?? null, maxRoundTripMiles],
            );
            return res.rows[0] ? mapSubscription(res.rows[0]) : null;
        });
    }

    /**
     * Deleting a subscription removes its trip forecast (FK cascade). The other calendars' trips
     * may have been chained through its stops, so the site is replanned on the next sync.
     */
    async deleteSubscription(siteId: string, subscriptionId: string): Promise<boolean> {
        const res = await this.withSiteEditLock(siteId, client => client.query(
            'DELETE FROM "SiteCalendarSubscription" WHERE site_id = $1 AND id = $2',
            [siteId, subscriptionId],
        ));
        return (res.rowCount ?? 0) > 0;
    }

    async recordFetch(subscriptionId: string, record: CalendarFetchRecord): Promise<void> {
        await writeFetchRecord(this.db, subscriptionId, record);
    }

    /** Where the forecast starts each car's day, and the zone its days are counted in. */
    async getSiteContext(siteId: string): Promise<SiteCalendarContext | null> {
        const res = await this.db.query<{ timezone: string; latitude: number | string | null; longitude: number | string | null }>(
            `SELECT s.timezone, l.latitude, l.longitude
             FROM "Site" s LEFT JOIN "SiteSolarLayout" l ON l.site_id = s.id
             WHERE s.id = $1`,
            [siteId],
        );
        const row = res.rows[0];
        if (!row) return null;
        const home = row.latitude !== null && row.longitude !== null
            ? { latitude: Number(row.latitude), longitude: Number(row.longitude) }
            : null;
        return { timeZone: row.timezone, home };
    }

    /**
     * What a plan depends on besides the calendars: the trips the user excluded and the places they
     * ignored. Pass it back to `replaceSiteTripForecasts`, which refuses to store a stale plan.
     */
    async forecastBasis(siteId: string): Promise<SiteForecastBasis> {
        return readForecastBasis(this.db, siteId);
    }

    /**
     * Replaces the forecasts of the given calendars in one transaction, if `basis` is still current;
     * otherwise stores nothing and returns null, so the caller re-plans. Trips chain across calendars,
     * so a stale exclusion or ignored place would leave other trips routed through it.
     *
     * `trips: null` drops a calendar's planned trips but keeps its exclusions (it failed to load).
     * `fetch` is recorded in the same transaction. The basis also covers the site's calendars and
     * their settings, so a calendar added, changed or deleted mid-sync refuses the plan too.
     * Trips for non-car or deleted jobs are skipped.
     */
    async replaceSiteTripForecasts(
        siteId: string,
        basis: SiteForecastBasis,
        forecasts: ReadonlyArray<{ subscriptionId: string; trips: readonly PlannedTrip[] | null; fetch?: CalendarFetchRecord }>,
    ): Promise<Map<string, TripForecast[]> | null> {
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            // Plan edits hold these rows too (withSiteEditLock), so the basis read below cannot
            // change before commit.
            const owned = await client.query<{ id: string }>(
                'SELECT id FROM "SiteCalendarSubscription" WHERE site_id = $1 ORDER BY id FOR UPDATE',
                [siteId],
            );
            const current = await readForecastBasis(client, siteId);
            if (
                current.calendars !== basis.calendars
                || !sameSet(current.excludedKeys, basis.excludedKeys)
                || !sameSet(current.ignoredLocationHashes, basis.ignoredLocationHashes)
            ) {
                await client.query('ROLLBACK');
                return null;
            }
            const ownedIds = new Set(owned.rows.map(row => row.id));
            const stored = new Map<string, TripForecast[]>();
            for (const { subscriptionId, trips, fetch } of forecasts) {
                if (!ownedIds.has(subscriptionId)) continue;
                // In the same transaction, so an edit committed after this cannot be overwritten by
                // a stale "parsed today" (which would let 304s keep an outdated plan).
                if (fetch) await writeFetchRecord(client, subscriptionId, fetch);
                if (trips === null) {
                    await client.query(
                        'DELETE FROM "SiteCalendarTripForecast" WHERE subscription_id = $1 AND NOT excluded',
                        [subscriptionId],
                    );
                } else {
                    await client.query('DELETE FROM "SiteCalendarTripForecast" WHERE subscription_id = $1', [subscriptionId]);
                    await insertTrips(client, siteId, subscriptionId, trips);
                }
                const res = await client.query<RawTripRow>(
                    `SELECT ${TRIP_COLUMNS} FROM "SiteCalendarTripForecast"
                     WHERE subscription_id = $1 ORDER BY start_at, vehicle_job_id`,
                    [subscriptionId],
                );
                stored.set(subscriptionId, res.rows.map(mapTrip));
            }
            await client.query('COMMIT');
            return stored;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }

    /** Trips across every subscription on the site, from `fromDate` (site-local) on. */
    async listTripForecasts(siteId: string, fromDate?: string): Promise<TripForecast[]> {
        const res = await this.db.query<RawTripRow>(
            `SELECT ${TRIP_COLUMNS} FROM "SiteCalendarTripForecast"
             WHERE site_id = $1 AND ($2::date IS NULL OR trip_date >= $2::date)
             ORDER BY start_at, vehicle_job_id`,
            [siteId, fromDate ?? null],
        );
        return res.rows.map(mapTrip);
    }

    /**
     * Excludes or restores a trip. Applied by (event, car), so it still lands when a sync replaced the
     * row (and its id) after the caller read it; returns false when the trip is gone.
     */
    async setTripExcluded(siteId: string, tripId: number, excluded: boolean): Promise<boolean> {
        const trip = await this.db.query<{ subscription_id: string; event_uid_hash: string; vehicle_job_id: string }>(
            'SELECT subscription_id, event_uid_hash, vehicle_job_id FROM "SiteCalendarTripForecast" WHERE site_id = $1 AND id = $2',
            [siteId, tripId],
        );
        const key = trip.rows[0];
        if (!key) return false;
        return this.withSiteEditLock(siteId, async client => {
            const res = await client.query(
                `UPDATE "SiteCalendarTripForecast" SET excluded = $5, updated_at = now()
                 WHERE site_id = $1 AND subscription_id = $2 AND event_uid_hash = $3 AND vehicle_job_id = $4`,
                [siteId, key.subscription_id, key.event_uid_hash, key.vehicle_job_id, excluded],
            );
            return (res.rowCount ?? 0) > 0;
        });
    }

    /** Ignores a place by raw LOCATION text (hashed here; the text is not stored). */
    async addIgnoredLocation(siteId: string, location: string, label: string): Promise<IgnoredLocation> {
        if (!location.trim()) throw new EvCalendarValidationError('Enter a location to ignore.');
        return this.insertIgnored(siteId, locationHash(siteId, location), label);
    }

    /** Ignores the place a forecast trip goes to; null when the trip is gone. */
    async ignoreTripLocation(siteId: string, tripId: number, label: string): Promise<IgnoredLocation | null> {
        const res = await this.db.query<{ location_hash: string }>(
            'SELECT location_hash FROM "SiteCalendarTripForecast" WHERE site_id = $1 AND id = $2',
            [siteId, tripId],
        );
        if (!res.rows[0]) return null;
        return this.insertIgnored(siteId, res.rows[0].location_hash, label);
    }

    private async insertIgnored(siteId: string, hash: string, rawLabel: string): Promise<IgnoredLocation> {
        const label = validateLabel(rawLabel, MAXIMUM_IGNORED_LOCATION_LABEL_LENGTH, 'place name');
        const res = await this.withSiteEditLock(siteId, client => client.query<{ id: string | number; label: string; created_at: Date }>(
            `INSERT INTO "SiteIgnoredLocation" (site_id, normalized_location_hash, label)
             VALUES ($1, $2, $3)
             ON CONFLICT (site_id, normalized_location_hash) DO UPDATE SET label = EXCLUDED.label
             RETURNING id, label, created_at`,
            [siteId, hash, label],
        ));
        const row = res.rows[0];
        return { id: Number(row.id), label: row.label, createdAt: row.created_at.toISOString() };
    }

    async listIgnoredLocations(siteId: string): Promise<IgnoredLocation[]> {
        const res = await this.db.query<{ id: string | number; label: string; created_at: Date }>(
            'SELECT id, label, created_at FROM "SiteIgnoredLocation" WHERE site_id = $1 ORDER BY label, id',
            [siteId],
        );
        return res.rows.map(row => ({ id: Number(row.id), label: row.label, createdAt: row.created_at.toISOString() }));
    }

    async removeIgnoredLocation(siteId: string, id: number): Promise<boolean> {
        const res = await this.withSiteEditLock(siteId, client =>
            client.query('DELETE FROM "SiteIgnoredLocation" WHERE site_id = $1 AND id = $2', [siteId, id]));
        return (res.rowCount ?? 0) > 0;
    }

    /**
     * Runs a change that affects the site's plan (an exclusion, ignored place, or calendar setting or
     * deletion) holding the site's calendar rows, so it serializes with `replaceSiteTripForecasts`.
     * It then clears every calendar's `last_parsed_at`, so the next sync re-reads them all (no 304)
     * and re-chains the site instead of keeping trips routed around the old plan.
     */
    private async withSiteEditLock<T>(siteId: string, edit: (client: PoolClient) => Promise<T>): Promise<T> {
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            await client.query('SELECT 1 FROM "SiteCalendarSubscription" WHERE site_id = $1 ORDER BY id FOR UPDATE', [siteId]);
            const result = await edit(client);
            await client.query('UPDATE "SiteCalendarSubscription" SET last_parsed_at = NULL WHERE site_id = $1', [siteId]);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }
}
