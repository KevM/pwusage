import { describe, expect, it } from 'vitest';
import { Temporal } from '@js-temporal/polyfill';
import { resolveCarDrivingSettings } from '../smart-shift-jobs';
import type { IcsEvent } from './ics-parse';
import type { EventInstance } from './ics-recurrence';
import {
    attributeTrips,
    carsForEvent,
    displayTitle,
    eventUidHash,
    extractTags,
    isVirtualLocation,
    locationHash,
    normalizeLocation,
    type CalendarCar,
} from './calendar-trips';

const BASE_CAR = { capacityKwh: 77, initialStateOfCharge: 40, targetStateOfCharge: 80, chargingLevel: 'level2' as const };
const car = (jobId: string, extra: Record<string, unknown> = {}): CalendarCar => ({
    jobId,
    driving: resolveCarDrivingSettings({ ...BASE_CAR, efficiencyMiPerKwh: 3.5, ...extra }),
});

function instance(overrides: Partial<IcsEvent> = {}, startIso = '2026-12-08T09:00:00-08:00[America/Los_Angeles]'): EventInstance {
    const start = Temporal.ZonedDateTime.from(startIso);
    return {
        event: {
            uid: 'uid-1', summary: 'Dentist', description: '', location: '500 Oak Ave, Palo Alto',
            status: null, transp: null,
            dtstart: { kind: 'datetime', local: start.toPlainDateTime(), utc: false, tzid: 'America/Los_Angeles' },
            dtend: null, duration: null, rrule: null, exdates: [], rdates: [], recurrenceId: null, thisAndFuture: false, attendees: [],
            ...overrides,
        },
        start,
        end: start.add({ hours: 1 }),
        recurrenceKey: start.toInstant().toString(),
    };
}

const options = (cars: CalendarCar[], extra: Partial<Parameters<typeof attributeTrips>[1]> = {}) => ({
    siteId: 's1', subscriptionId: 'sub-1', cars, taggedOnly: false, ignoredLocationHashes: new Set<string>(), ...extra,
});

describe('virtual locations', () => {
    it.each([
        'https://us02web.zoom.us/j/123456', 'Zoom', 'Microsoft Teams Meeting', 'meet.google.com/abc-defg-hij',
        'Phone', 'Online', 'WFH', 'Webex', '+1 (555) 010-2000', 'tel:+15550102000', 'TBD',
    ])('treats %s as virtual', location => {
        expect(isVirtualLocation(location)).toBe(true);
    });

    it.each(['Costco Wholesale, Mountain View', '1 Infinite Loop, Cupertino, CA', 'YMCA', 'Teams practice field at Lincoln Park'])(
        'treats %s as a place', location => {
            expect(isVirtualLocation(location)).toBe(false);
        },
    );
});

describe('tags, titles and hashes', () => {
    it('extracts case-insensitive #tags but not URL fragments or mid-word hashes', () => {
        expect(extractTags('Soccer #Ioniq5 (#model_3)', 'Bring cleats #IONIQ5\nhttps://x.example/#anchor c#sharp'))
            .toEqual(['ioniq5', 'model_3']);
    });

    it('drops tags from the title and truncates to 60 characters', () => {
        expect(displayTitle('Soccer practice #ioniq5')).toBe('Soccer practice');
        const long = displayTitle('A'.repeat(80));
        expect([...long]).toHaveLength(60);
        expect(long.endsWith('…')).toBe(true);
        expect(displayTitle('#ioniq5')).toBe('Calendar event');
    });

    it('hashes locations per site after normalizing, and UIDs per instance', () => {
        expect(normalizeLocation('  123 Main St., Suite #4 ')).toBe('123 main st suite 4');
        expect(locationHash('s1', '123 Main St.')).toBe(locationHash('s1', '123 main st'));
        expect(locationHash('s1', '123 Main St.')).not.toBe(locationHash('s2', '123 Main St.'));
        expect(eventUidHash('sub', 'uid', 'a')).toMatch(/^[0-9a-f]{64}$/);
        expect(eventUidHash('sub', 'uid', 'a')).not.toBe(eventUidHash('sub', 'uid', 'b'));
    });
});

describe('carsForEvent', () => {
    const ioniq = car('ioniq', { calendarTags: ['ioniq5'] });
    const model3 = car('model3', { calendarTags: ['m3'], isDefaultCalendarCar: true });

    it('matches every tagged car, else the default, unless tagged-only', () => {
        expect(carsForEvent(['ioniq5'], [ioniq, model3], false).map(c => c.jobId)).toEqual(['ioniq']);
        expect(carsForEvent(['ioniq5', 'm3'], [ioniq, model3], false).map(c => c.jobId)).toEqual(['ioniq', 'model3']);
        expect(carsForEvent([], [ioniq, model3], false).map(c => c.jobId)).toEqual(['model3']);
        expect(carsForEvent(['unknown'], [ioniq, model3], false).map(c => c.jobId)).toEqual(['model3']);
        expect(carsForEvent([], [ioniq, model3], true)).toEqual([]);
    });

    it('uses a lone EV as the default, but never guesses between several unmarked cars', () => {
        expect(carsForEvent([], [ioniq], false).map(c => c.jobId)).toEqual(['ioniq']);
        expect(carsForEvent([], [ioniq, car('other')], false)).toEqual([]);
    });
});

describe('attributeTrips', () => {
    it('filters non-drives and counts each reason', () => {
        const ignored = locationHash('s1', 'Office');
        const result = attributeTrips([
            instance({ uid: 'none', location: '' }),
            instance({ uid: 'zoom', location: 'https://zoom.us/j/1' }),
            instance({ uid: 'free', transp: 'TRANSPARENT' }),
            instance({ uid: 'declined', attendees: [{ email: 'a@x.com', partstat: 'DECLINED' }] }),
            instance({ uid: 'office', location: 'office' }),
            instance({ uid: 'keep', summary: 'Costco run #ioniq5' }),
        ], options([car('ioniq', { calendarTags: ['ioniq5'] })], { ignoredLocationHashes: new Set([ignored]) }));
        expect(result.excluded).toEqual({
            no_location: 1, virtual: 1, declined: 1, transparent: 1, ignored_location: 1, no_vehicle: 0,
        });
        expect(result.trips).toHaveLength(1);
        expect(result.trips[0]).toMatchObject({ vehicleJobId: 'ioniq', localDate: '2026-12-08', displayTitle: 'Costco run' });
    });

    it('declines by the owner attendee when known, else only when everyone declined', () => {
        const attendees = [
            { email: 'me@home.example', partstat: 'DECLINED' },
            { email: 'friend@x.example', partstat: 'ACCEPTED' },
        ];
        const cars = [car('ioniq')];
        expect(attributeTrips([instance({ attendees })], options(cars)).trips).toHaveLength(1);
        expect(attributeTrips([instance({ attendees })], options(cars, { ownerEmails: ['ME@home.example'] })).trips).toHaveLength(0);
    });

    it('splits a shared calendar across cars by tag and skips untagged events when tagged-only', () => {
        const cars = [car('ioniq', { calendarTags: ['ioniq5'] }), car('m3', { calendarTags: ['m3'] })];
        const result = attributeTrips([
            instance({ uid: 'a', summary: 'Soccer #ioniq5' }),
            instance({ uid: 'b', description: 'Carpool #M3' }),
            instance({ uid: 'c', summary: 'Groceries' }),
        ], options(cars, { taggedOnly: true }));
        expect(result.trips.map(t => t.vehicleJobId)).toEqual(['ioniq', 'm3']);
        expect(result.excluded.no_vehicle).toBe(1);
    });
});
