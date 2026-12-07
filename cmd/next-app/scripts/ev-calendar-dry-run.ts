import { loadEnvConfig } from '@next/env';
import path from 'path';
import { parseArgs } from 'node:util';

/**
 * Dry run of the calendar EV trip forecast against a real calendar and Apple Maps. Writes nothing:
 * it fetches the .ics, expands the next 10 days, attributes events to one car, chains each day
 * through Apple Maps and prints the trips. Never prints the calendar URL or event locations.
 *
 * Inputs (flags win over env):
 *   --ics <url>          or EV_CALENDAR_ICS_URL   the calendar's secret .ics / webcal link
 *   --home <lat,lng>     or EV_CALENDAR_HOME      home coordinates (or an address, geocoded once)
 *   --site <id>          read home and time zone from the site's solar setup (read-only DB query)
 *   --tz <zone>          default America/Los_Angeles (ignored with --site)
 *   --efficiency <mi/kWh> default 3.5; --tags a,b; --tagged-only; --max-round-trip <miles> default 300
 *   --env-dir <dir>      where .env / .env.local live (default: this app)
 * Apple Maps: APPLE_MAPS_TEAM_ID, APPLE_MAPS_KEY_ID, APPLE_MAPS_PRIVATE_KEY.
 *
 * Usage: npx tsx scripts/ev-calendar-dry-run.ts --site 2252268092126997
 */

const { values } = parseArgs({
    options: {
        ics: { type: 'string' },
        home: { type: 'string' },
        site: { type: 'string' },
        tz: { type: 'string' },
        efficiency: { type: 'string' },
        tags: { type: 'string' },
        'tagged-only': { type: 'boolean' },
        'max-round-trip': { type: 'string' },
        'env-dir': { type: 'string' },
    },
});

loadEnvConfig(values['env-dir'] ?? path.resolve(__dirname, '../'));

async function main(): Promise<void> {
    // Imported after the env loads.
    const { Temporal } = await import('@js-temporal/polyfill');
    const { resolveCarDrivingSettings } = await import('../src/lib/smart-shift-jobs');
    const { appleMapsCredentialsFromEnv, createAppleMapsClient, createAppleMapsTripRouter } = await import('../src/lib/ev-calendar/apple-maps-client');
    const { attributeTrips } = await import('../src/lib/ev-calendar/calendar-trips');
    const { fetchIcs } = await import('../src/lib/ev-calendar/ics-fetch');
    const { parseIcs } = await import('../src/lib/ev-calendar/ics-parse');
    const { expandEvents, forecastWindow } = await import('../src/lib/ev-calendar/ics-recurrence');
    const { chainDailyTrips } = await import('../src/lib/ev-calendar/trip-chainer');

    const icsUrl = values.ics ?? process.env.EV_CALENDAR_ICS_URL;
    const homeInput = values.home ?? process.env.EV_CALENDAR_HOME;
    const credentials = appleMapsCredentialsFromEnv();
    const missing = [
        !icsUrl && '--ics or EV_CALENDAR_ICS_URL',
        !homeInput && !values.site && '--home, EV_CALENDAR_HOME or --site',
        !credentials && 'APPLE_MAPS_TEAM_ID / APPLE_MAPS_KEY_ID / APPLE_MAPS_PRIVATE_KEY (all three, valid IDs)',
    ].filter(Boolean);
    if (missing.length > 0 || !icsUrl || !credentials) {
        console.error(`Missing: ${missing.join('; ')}`);
        process.exit(2);
    }

    const client = createAppleMapsClient({ credentials });
    let timeZone = values.tz ?? 'America/Los_Angeles';
    let home: { latitude: number; longitude: number } | null = null;
    if (values.site) {
        const { EvCalendarRepo } = await import('../src/lib/ev-calendar/ev-calendar-repo');
        const { pool } = await import('../src/lib/db');
        const context = await new EvCalendarRepo().getSiteContext(values.site);
        await pool.end();
        if (!context) throw new Error('Site not found');
        timeZone = context.timeZone;
        home = context.home;
        if (!home) throw new Error('Site has no solar-setup location');
    } else if (homeInput) {
        const coordinates = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(homeInput);
        home = coordinates
            ? { latitude: Number(coordinates[1]), longitude: Number(coordinates[2]) }
            : await client.geocode(homeInput);
        if (!home) throw new Error('Home address not found');
    }

    const now = Temporal.Now.instant();
    const started = Date.now();
    const fetched = await fetchIcs(icsUrl);
    if (fetched.status !== 'ok') throw new Error(`Unexpected ${fetched.status}`);
    const parsed = parseIcs(fetched.body);
    const expansion = expandEvents(parsed.events, forecastWindow(now, timeZone));

    const driving = resolveCarDrivingSettings({
        capacityKwh: 75, initialStateOfCharge: 50, targetStateOfCharge: 80, chargingLevel: 'level2',
        efficiencyMiPerKwh: Number(values.efficiency ?? 3.5),
        calendarTags: values.tags ? values.tags.split(',').map(t => t.trim().toLowerCase()) : [],
        isDefaultCalendarCar: true,
    });
    const attribution = attributeTrips(expansion.instances, {
        siteId: 'dry-run', subscriptionId: 'dry-run', cars: [{ jobId: 'ev', driving }],
        taggedOnly: values['tagged-only'] ?? false, ignoredLocationHashes: new Set(),
    });
    const planned = await chainDailyTrips(attribution.trips, {
        home: home!,
        router: createAppleMapsTripRouter(client, home!),
        maxRoundTripMiles: Number(values['max-round-trip'] ?? 300),
        drivingByJob: new Map([['ev', driving]]),
    });

    console.log(`Time zone ${timeZone}; ${parsed.events.length} events, ${expansion.instances.length} instances in the window, ${planned.length} trips (${Date.now() - started} ms).`);
    console.log('Expansion:', JSON.stringify(expansion.stats));
    console.log('Filtered out:', JSON.stringify(attribution.excluded));
    console.table(planned.map(trip => ({
        date: trip.localDate,
        start: trip.start.toPlainTime().toString().slice(0, 5),
        title: trip.displayTitle,
        miles: trip.distanceMiles,
        wallKwh: trip.estimatedWallKwh,
        chained: trip.chainedFromPrevious,
        skipped: trip.skipReason ?? '',
    })));
    const byDay = new Map<string, { miles: number; kwh: number }>();
    for (const trip of planned) {
        const day = byDay.get(trip.localDate) ?? { miles: 0, kwh: 0 };
        day.miles += trip.distanceMiles ?? 0;
        day.kwh += trip.estimatedWallKwh ?? 0;
        byDay.set(trip.localDate, day);
    }
    console.table([...byDay].map(([date, day]) => ({ date, miles: Math.round(day.miles * 10) / 10, wallKwh: Math.round(day.kwh * 100) / 100 })));
}

main().catch(error => {
    // Error messages here never include the calendar URL or Maps key.
    console.error(error instanceof Error ? `${error.name}: ${error.message}` : 'Failed');
    process.exit(1);
});
