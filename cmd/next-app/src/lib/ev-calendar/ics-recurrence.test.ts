import { describe, expect, it } from 'vitest';
import { Temporal } from '@js-temporal/polyfill';
import { parseIcs, parseContentLine, unescapeText } from './ics-parse';
import { expandEvents, forecastWindow, MAX_INSTANCES, parseRule, resolveTimeZone } from './ics-recurrence';

const SITE_TZ = 'America/Los_Angeles';
// Monday 2026-12-07, 10:00 PST. Window: Sun 12-06 00:00 → Fri 12-18 00:00 (PST).
const NOW = Temporal.Instant.from('2026-12-07T18:00:00Z');

function calendar(...events: string[]): string {
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...events, 'END:VCALENDAR'].join('\r\n');
}

function vevent(lines: string[]): string {
    return ['BEGIN:VEVENT', ...lines, 'END:VEVENT'].join('\r\n');
}

function expand(ics: string, now = NOW, zone = SITE_TZ) {
    return expandEvents(parseIcs(ics).events, forecastWindow(now, zone));
}

const localStarts = (result: ReturnType<typeof expand>) =>
    result.instances.map(i => i.start.toPlainDateTime().toString().slice(0, 16));

describe('parseIcs', () => {
    it('unfolds lines, unescapes text, reads quoted params and skips nested VALARM properties', () => {
        const ics = calendar(vevent([
            'UID:abc@example.com',
            'SUMMARY:Dentist\\, then Costco #Ioniq5',
            'DESCRIPTION:Line one\\nLine t',
            ' wo',
            'LOCATION:123 Main St\\; Suite 4',
            'DTSTART;TZID="America/Los_Angeles":20261208T090000',
            'DTEND;TZID=America/Los_Angeles:20261208T100000',
            'ATTENDEE;CN="Doe, Jane";PARTSTAT=DECLINED:mailto:Jane@Example.com',
            'BEGIN:VALARM',
            'TRIGGER:-PT15M',
            'DESCRIPTION:alarm text that must not leak',
            'END:VALARM',
            'TRANSP:OPAQUE',
        ]));
        const { events, malformed } = parseIcs(ics);
        expect(malformed).toBe(0);
        expect(events).toHaveLength(1);
        const [event] = events;
        expect(event.summary).toBe('Dentist, then Costco #Ioniq5');
        expect(event.description).toBe('Line one\nLine two');
        expect(event.location).toBe('123 Main St; Suite 4');
        expect(event.dtstart).toMatchObject({ kind: 'datetime', utc: false, tzid: 'America/Los_Angeles' });
        expect(event.attendees).toEqual([{ email: 'jane@example.com', partstat: 'DECLINED' }]);
        expect(event.transp).toBe('OPAQUE');
    });

    it('drops events without a UID or a readable DTSTART', () => {
        const { events, malformed } = parseIcs(calendar(
            vevent(['SUMMARY:no uid', 'DTSTART:20261208T090000Z']),
            vevent(['UID:x', 'DTSTART:garbage']),
            vevent(['UID:ok', 'DTSTART:20261208T090000Z']),
        ));
        expect(events.map(e => e.uid)).toEqual(['ok']);
        expect(malformed).toBe(2);
    });

    it('parses content lines with colons inside quoted parameters', () => {
        expect(parseContentLine('DTSTART;TZID="/mozilla.org/20050126_1/America/New_York":20261208T090000')).toEqual({
            name: 'DTSTART',
            params: { TZID: '/mozilla.org/20050126_1/America/New_York' },
            value: '20261208T090000',
        });
        expect(unescapeText('a\\\\b\\,c\\;d\\Ne')).toBe('a\\b,c;d\ne');
    });

    it('normalizes multi-line iCloud LOCATION and falls back to X-APPLE-STRUCTURED-LOCATION', () => {
        const ics = calendar(
            vevent([
                'UID:icloud-multiline',
                'DTSTART:20261208T150000Z',
                'DTEND:20261208T160000Z',
                'LOCATION:Coffee Shop\\n123 Main St\\nAustin\\, TX 78701',
            ]),
            vevent([
                'UID:icloud-structured',
                'DTSTART:20261208T180000Z',
                'DTEND:20261208T190000Z',
                'X-APPLE-STRUCTURED-LOCATION;VALUE=URI;X-ADDRESS="456 Oak Ave\\nAustin\\, TX 78702";X-TITLE="Clinic":geo:30.26,-97.74',
            ]),
        );
        const { events } = parseIcs(ics);
        expect(events.map(e => e.location)).toEqual([
            'Coffee Shop, 123 Main St, Austin, TX 78701',
            '456 Oak Ave, Austin, TX 78702',
        ]);
    });

    it('discards historical non-recurring events before windowStart while retaining recurring masters and upcoming events', () => {
        const ics = calendar(
            vevent(['UID:old-single', 'DTSTART:20200105T100000Z', 'DTEND:20200105T110000Z']),
            vevent(['UID:old-recurring', 'DTSTART:20200105T100000Z', 'DTEND:20200105T110000Z', 'RRULE:FREQ=WEEKLY']),
            vevent(['UID:upcoming', 'DTSTART:20261209T100000Z', 'DTEND:20261209T110000Z']),
        );
        const { events, truncated } = parseIcs(ics, {
            windowStart: Temporal.Instant.from('2026-12-07T00:00:00Z'),
        });
        expect(truncated).toBe(false);
        expect(events.map(e => e.uid)).toEqual(['old-recurring', 'upcoming']);
    });
});

describe('forecastWindow', () => {
    it('covers yesterday through today + 10 days in the site zone', () => {
        const window = forecastWindow(NOW, SITE_TZ);
        expect(window.start.toString()).toBe('2026-12-06T08:00:00Z');
        expect(window.end.toString()).toBe('2026-12-18T08:00:00Z');
    });
});

describe('expandEvents', () => {
    it('places single events by TZID, UTC and floating time, and skips events outside the window', () => {
        const result = expand(calendar(
            vevent(['UID:tz', 'DTSTART;TZID=America/New_York:20261208T120000', 'DTEND;TZID=America/New_York:20261208T130000']),
            vevent(['UID:utc', 'DTSTART:20261209T170000Z', 'DURATION:PT90M']),
            vevent(['UID:floating', 'DTSTART:20261210T080000']),
            vevent(['UID:past', 'DTSTART:20261201T080000Z']),
            vevent(['UID:far', 'DTSTART:20261225T080000Z']),
        ));
        expect(result.instances.map(i => [i.event.uid, i.start.toString().slice(0, 16), i.end.toString().slice(11, 16)])).toEqual([
            ['tz', '2026-12-08T09:00', '10:00'],
            ['utc', '2026-12-09T09:00', '10:30'],
            ['floating', '2026-12-10T08:00', '08:00'],
        ]);
    });

    it('counts all-day and cancelled events instead of returning them', () => {
        const result = expand(calendar(
            vevent(['UID:allday', 'DTSTART;VALUE=DATE:20261208', 'DTEND;VALUE=DATE:20261209']),
            vevent(['UID:cancelled', 'DTSTART:20261208T170000Z', 'STATUS:CANCELLED']),
        ));
        expect(result.instances).toEqual([]);
        expect(result.stats).toMatchObject({ allDay: 1, cancelled: 1 });
    });

    it('expands a years-old weekly rule with EXDATE, a moved instance and a cancelled instance', () => {
        const result = expand(calendar(
            vevent([
                'UID:standup',
                'DTSTART;TZID=America/Los_Angeles:20240102T090000',
                'DTEND;TZID=America/Los_Angeles:20240102T091500',
                'RRULE:FREQ=WEEKLY;BYDAY=TU,TH',
                'EXDATE;TZID=America/Los_Angeles:20261210T090000',
            ]),
            vevent([
                'UID:standup',
                'RECURRENCE-ID;TZID=America/Los_Angeles:20261215T090000',
                'DTSTART;TZID=America/Los_Angeles:20261215T140000',
                'DTEND;TZID=America/Los_Angeles:20261215T150000',
                'SUMMARY:Moved standup',
            ]),
            vevent([
                'UID:standup',
                'RECURRENCE-ID;TZID=America/Los_Angeles:20261217T090000',
                'DTSTART;TZID=America/Los_Angeles:20261217T090000',
                'STATUS:CANCELLED',
            ]),
        ));
        expect(localStarts(result)).toEqual(['2026-12-08T09:00', '2026-12-15T14:00']);
        expect(result.instances[1].event.summary).toBe('Moved standup');
        // The moved instance keeps its original start as its stable key.
        expect(result.instances[1].recurrenceKey).toBe('2026-12-15T17:00:00Z');
        expect(result.stats).toMatchObject({ cancelled: 1, capped: false });
    });

    it('keeps wall-clock time across a DST change', () => {
        // US DST starts Sunday 2027-03-14.
        const now = Temporal.Instant.from('2027-03-10T17:00:00Z');
        const result = expand(calendar(vevent([
            'UID:gym',
            'DTSTART;TZID=America/New_York:20270101T090000',
            'RRULE:FREQ=WEEKLY;BYDAY=FR',
        ])), now, 'America/New_York');
        expect(result.instances.map(i => i.start.toInstant().toString())).toEqual([
            '2027-03-12T14:00:00Z',
            '2027-03-19T13:00:00Z',
        ]);
        expect(result.instances.map(i => i.start.hour)).toEqual([9, 9]);
    });

    it('counts COUNT from DTSTART and stops at UNTIL', () => {
        const result = expand(calendar(
            vevent(['UID:count', 'DTSTART;TZID=America/Los_Angeles:20261201T070000', 'RRULE:FREQ=DAILY;COUNT=10']),
            vevent(['UID:until', 'DTSTART;TZID=America/Los_Angeles:20261101T180000', 'RRULE:FREQ=DAILY;INTERVAL=2;UNTIL=20261211T020000Z']),
        ));
        expect(result.instances.filter(i => i.event.uid === 'count').map(i => i.start.day)).toEqual([6, 7, 8, 9, 10]);
        // Every other day from Nov 1: Dec 7, 9 in window; Dec 11 18:00 PST is after UNTIL (Dec 10 18:00 PST).
        expect(result.instances.filter(i => i.event.uid === 'until').map(i => i.start.day)).toEqual([7, 9]);
    });

    it('expands monthly ordinal weekdays and month days', () => {
        const now = Temporal.Instant.from('2026-12-21T18:00:00Z');
        const result = expand(calendar(
            vevent(['UID:last-fri', 'DTSTART;TZID=America/Los_Angeles:20250131T170000', 'RRULE:FREQ=MONTHLY;BYDAY=-1FR']),
            vevent(['UID:second-tue', 'DTSTART;TZID=America/Los_Angeles:20250114T170000', 'RRULE:FREQ=MONTHLY;BYDAY=2TU']),
            vevent(['UID:31st', 'DTSTART;TZID=America/Los_Angeles:20250131T080000', 'RRULE:FREQ=MONTHLY']),
        ), now);
        expect(result.instances.map(i => [i.event.uid, i.start.toPlainDate().toString()])).toEqual([
            ['last-fri', '2026-12-25'],
            ['31st', '2026-12-31'],
        ]);
        // The 2nd Tuesday of December (Dec 8) is before that window; January's is Jan 12.
        const january = expand(calendar(
            vevent(['UID:second-tue', 'DTSTART;TZID=America/Los_Angeles:20250114T170000', 'RRULE:FREQ=MONTHLY;BYDAY=2TU']),
        ), Temporal.Instant.from('2027-01-05T18:00:00Z'));
        expect(january.instances.map(i => i.start.toPlainDate().toString())).toEqual(['2027-01-12']);
    });

    it('picks positions from each period with BYSETPOS, as Outlook writes "first" and "last"', () => {
        const now = Temporal.Instant.from('2026-12-28T18:00:00Z'); // window Dec 27, 2026 – Jan 7, 2027
        const result = expand(calendar(
            // First Tuesday of the month.
            vevent(['UID:first-tue', 'DTSTART;TZID=America/Los_Angeles:20250107T090000', 'RRULE:FREQ=MONTHLY;BYDAY=TU;BYSETPOS=1']),
            // Last weekday of the month.
            vevent(['UID:last-weekday', 'DTSTART;TZID=America/Los_Angeles:20250131T090000',
                'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1']),
            // Second weekday of each week.
            vevent(['UID:second-weekday', 'DTSTART;TZID=America/Los_Angeles:20250107T120000',
                'RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=2']),
            // First Sunday of January.
            vevent(['UID:yearly', 'DTSTART;TZID=America/Los_Angeles:20250105T080000', 'RRULE:FREQ=YEARLY;BYMONTH=1;BYDAY=SU;BYSETPOS=1']),
        ), now);
        expect(result.instances.map(i => [i.event.uid, i.start.toPlainDate().toString()])).toEqual([
            ['second-weekday', '2026-12-29'],
            ['last-weekday', '2026-12-31'],
            ['yearly', '2027-01-03'],
            ['first-tue', '2027-01-05'],
            ['second-weekday', '2027-01-05'],
        ]);
        expect(result.stats.unsupportedRecurrence).toBe(0);
        expect(parseRule('FREQ=MONTHLY;BYDAY=TU;BYSETPOS=0')).toBeNull();
        expect(parseRule('FREQ=MONTHLY;BYDAY=TU;BYSETPOS=400')).toBeNull();
    });

    it('does not count an unsupported rule that ended before the window', () => {
        const result = expand(calendar(
            vevent(['UID:old-hourly', 'DTSTART:20230101T170000Z', 'RRULE:FREQ=HOURLY;UNTIL=20230404T220000Z']),
            vevent(['UID:live-hourly', 'DTSTART:20261201T170000Z', 'RRULE:FREQ=HOURLY']),
        ));
        expect(result.stats.unsupportedRecurrence).toBe(1);
    });

    it('marks rules it cannot expand as unsupported rather than guessing', () => {
        const result = expand(calendar(
            vevent(['UID:yearday', 'DTSTART:20261201T170000Z', 'RRULE:FREQ=YEARLY;BYYEARDAY=100']),
            vevent(['UID:hourly', 'DTSTART:20261201T170000Z', 'RRULE:FREQ=HOURLY']),
        ));
        expect(result.instances).toEqual([]);
        expect(result.stats.unsupportedRecurrence).toBe(2);
        expect(parseRule('FREQ=WEEKLY;BYDAY=1MO')).toBeNull();
        expect(parseRule('FREQ=DAILY;INTERVAL=0')).toBeNull();
    });

    it('expands yearly BYDAY and BYMONTHDAY across the whole year when BYMONTH is absent', () => {
        const result = expand(calendar(
            vevent(['UID:mondays', 'DTSTART;TZID=America/Los_Angeles:20250106T090000', 'RRULE:FREQ=YEARLY;BYDAY=MO']),
            vevent(['UID:tenth', 'DTSTART;TZID=America/Los_Angeles:20250110T090000', 'RRULE:FREQ=YEARLY;BYMONTHDAY=10']),
            // A year-relative ordinal ("the 20th Monday of the year") is not supported.
            vevent(['UID:ordinal', 'DTSTART;TZID=America/Los_Angeles:20250106T090000', 'RRULE:FREQ=YEARLY;BYDAY=1MO']),
        ));
        expect(result.instances.map(i => [i.event.uid, i.start.toPlainDate().toString()])).toEqual([
            ['mondays', '2026-12-07'],
            ['tenth', '2026-12-10'],
            ['mondays', '2026-12-14'],
        ]);
        expect(result.stats.unsupportedRecurrence).toBe(1);
    });

    it('skips recurrences in a spring-forward gap without counting them toward COUNT', () => {
        // 2:30 AM does not exist on Mar 14, 2027 in New York; COUNT=3 is Mar 7, 21 and 28.
        const result = expand(calendar(vevent([
            'UID:gap', 'DTSTART;TZID=America/New_York:20270307T023000', 'RRULE:FREQ=WEEKLY;COUNT=3',
        ])), Temporal.Instant.from('2027-03-20T18:00:00Z'), 'America/New_York');
        expect(result.instances.map(i => i.start.toPlainDateTime().toString().slice(0, 16))).toEqual([
            '2027-03-21T02:30', '2027-03-28T02:30',
        ]);
    });

    it('keeps the requested wall-clock time when DTSTART itself falls in a spring-forward gap', () => {
        const result = expand(calendar(vevent([
            'UID:gap-start', 'DTSTART;TZID=America/New_York:20270314T023000', 'RRULE:FREQ=WEEKLY',
        ])), Temporal.Instant.from('2027-03-20T18:00:00Z'), 'America/New_York');
        expect(result.instances.map(i => i.start.toPlainDateTime().toString().slice(0, 16))).toEqual([
            '2027-03-21T02:30', '2027-03-28T02:30',
        ]);
    });

    it('reports a series with a this-and-future override as unsupported instead of ignoring the range', () => {
        const result = expand(calendar(
            vevent(['UID:daily', 'DTSTART;TZID=America/Los_Angeles:20261201T080000', 'RRULE:FREQ=DAILY', 'LOCATION:Office']),
            vevent(['UID:daily', 'RECURRENCE-ID;RANGE=THISANDFUTURE;TZID=America/Los_Angeles:20261207T080000',
                'DTSTART;TZID=America/Los_Angeles:20261207T080000', 'STATUS:CANCELLED']),
        ));
        expect(result.instances).toEqual([]);
        expect(result.stats.unsupportedRecurrence).toBe(1);
    });

    it('treats an RDATE naming an existing occurrence in another zone as the same instance', () => {
        const result = expand(calendar(vevent([
            'UID:dup', 'DTSTART;TZID=America/Los_Angeles:20261208T090000', 'RRULE:FREQ=DAILY;COUNT=2',
            'RDATE;TZID=Europe/London:20261208T170000',
        ])));
        expect(result.instances.map(i => i.start.toInstant().toString())).toEqual(['2026-12-08T17:00:00Z', '2026-12-09T17:00:00Z']);
    });

    it('counts a rule with an impossible UNTIL date as unsupported instead of failing the calendar', () => {
        const result = expand(calendar(
            vevent(['UID:bad-until', 'DTSTART;TZID=America/Los_Angeles:20261201T070000', 'RRULE:FREQ=DAILY;UNTIL=20260230']),
            vevent(['UID:ok', 'DTSTART;TZID=America/Los_Angeles:20261208T070000']),
        ));
        expect(result.instances.map(i => i.event.uid)).toEqual(['ok']);
        expect(result.stats.unsupportedRecurrence).toBe(1);
    });

    it('repeats a UTC DTSTART at the same UTC time across a DST change', () => {
        // Window Oct 30 – Nov 10 (PDT → PST on Nov 1).
        const result = expand(calendar(vevent([
            'UID:utc-daily', 'DTSTART:20261001T160000Z', 'DTEND:20261001T170000Z', 'RRULE:FREQ=DAILY',
        ])), Temporal.Instant.from('2026-10-31T18:00:00Z'));
        expect(result.instances.length).toBeGreaterThan(5);
        expect(new Set(result.instances.map(i => i.start.toInstant().toString().slice(11)))).toEqual(new Set(['16:00:00Z']));
        expect(result.instances.every(i => i.end.toInstant().toString().endsWith('T17:00:00Z'))).toBe(true);
    });

    it('jumps a decades-old open-ended rule straight to the window', () => {
        const result = expand(calendar(vevent([
            'UID:ancient', 'DTSTART;TZID=America/Los_Angeles:19900101T060000', 'RRULE:FREQ=DAILY',
        ])));
        expect(result.instances).toHaveLength(12);
        expect(result.stats.capped).toBe(false);
    });

    it('stops at the calendar-wide instance cap', () => {
        const events = Array.from({ length: 200 }, (_, n) => vevent([
            `UID:daily-${n}`, 'DTSTART:20261101T170000Z', 'RRULE:FREQ=DAILY',
        ]));
        const result = expand(calendar(...events));
        expect(result.instances).toHaveLength(MAX_INSTANCES);
        expect(result.stats.capped).toBe(true);
    });

    it('resolves vendor-prefixed and Windows TZIDs, falling back to the site zone', () => {
        expect(resolveTimeZone('/mozilla.org/20050126_1/America/New_York', SITE_TZ)).toBe('America/New_York');
        expect(resolveTimeZone('Eastern Standard Time', SITE_TZ)).toBe('America/New_York');
        expect(resolveTimeZone('Customized Time Zone', SITE_TZ)).toBe(SITE_TZ);
        expect(resolveTimeZone(null, SITE_TZ)).toBe(SITE_TZ);
    });
});
