import { Temporal } from '@js-temporal/polyfill';

// Minimal RFC 5545 reader for VEVENTs: enough for subscribed calendars (Google, iCloud, Outlook,
// Fastmail) without a dependency. Unknown properties are ignored; malformed events are dropped
// rather than failing the whole calendar.

/** Hard cap on retained VEVENTs (upcoming or recurring) read from one calendar; the rest are ignored. */
export const ICS_MAX_EVENTS = 10_000;

export interface IcsProperty {
    /** Uppercase property name. */
    name: string;
    /** Uppercase parameter names; values unquoted. */
    params: Record<string, string>;
    value: string;
}

export type IcsDateValue =
    | { kind: 'date'; date: Temporal.PlainDate }
    /** `utc` values carry a Z; otherwise `tzid` names the zone, or neither means floating time. */
    | { kind: 'datetime'; local: Temporal.PlainDateTime; utc: boolean; tzid: string | null };

export interface IcsAttendee {
    email: string | null;
    partstat: string | null;
}

export interface IcsEvent {
    uid: string;
    summary: string;
    description: string;
    location: string;
    /** Uppercase STATUS (CONFIRMED, TENTATIVE, CANCELLED), or null. */
    status: string | null;
    /** Uppercase TRANSP (OPAQUE, TRANSPARENT), or null. */
    transp: string | null;
    dtstart: IcsDateValue;
    dtend: IcsDateValue | null;
    duration: Temporal.Duration | null;
    rrule: string | null;
    exdates: IcsDateValue[];
    rdates: IcsDateValue[];
    recurrenceId: IcsDateValue | null;
    /** `RECURRENCE-ID;RANGE=THISANDFUTURE`: the override applies to this and every later instance. */
    thisAndFuture: boolean;
    attendees: IcsAttendee[];
}

export interface IcsParseResult {
    events: IcsEvent[];
    /** VEVENTs dropped because a required property was missing or unreadable. */
    malformed: number;
    /** True when the calendar had more than ICS_MAX_EVENTS events. */
    truncated: boolean;
}

/** Joins folded lines (CRLF or LF followed by a space or tab). */
export function unfoldLines(text: string): string[] {
    return text.replace(/\r\n|\r/g, '\n').replace(/\n[ \t]/g, '').split('\n');
}

/** Splits `NAME;PARAM=a;PARAM2="b:c":value`, respecting quoted parameter values. */
export function parseContentLine(line: string): IcsProperty | null {
    let index = 0;
    let inQuotes = false;
    let colon = -1;
    for (; index < line.length; index += 1) {
        const char = line[index];
        if (char === '"') inQuotes = !inQuotes;
        else if (char === ':' && !inQuotes) {
            colon = index;
            break;
        }
    }
    if (colon <= 0) return null;
    const head = line.slice(0, colon);
    const value = line.slice(colon + 1);
    const parts: string[] = [];
    let current = '';
    inQuotes = false;
    for (const char of head) {
        if (char === '"') inQuotes = !inQuotes;
        if (char === ';' && !inQuotes) {
            parts.push(current);
            current = '';
        } else current += char;
    }
    parts.push(current);
    const name = parts[0].trim().toUpperCase();
    if (!name) return null;
    const params: Record<string, string> = {};
    for (const part of parts.slice(1)) {
        const eq = part.indexOf('=');
        if (eq <= 0) continue;
        params[part.slice(0, eq).trim().toUpperCase()] = part.slice(eq + 1).trim().replace(/^"|"$/g, '');
    }
    return { name, params, value };
}

/** Undoes TEXT escaping (`\n`, `\,`, `\;`, `\\`). */
export function unescapeText(value: string): string {
    return value.replace(/\\([nN,;\\])/g, (_match, char: string) => (char === 'n' || char === 'N' ? '\n' : char));
}

const DATE = /^(\d{4})(\d{2})(\d{2})$/;
const DATE_TIME = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/;

/** Parses one DATE or DATE-TIME value; `tzid` comes from the property's TZID parameter. */
export function parseDateValue(raw: string, params: Record<string, string>): IcsDateValue | null {
    const value = raw.trim();
    try {
        const dateMatch = DATE.exec(value);
        if (dateMatch && (params.VALUE === undefined || params.VALUE.toUpperCase() === 'DATE')) {
            return {
                kind: 'date',
                date: Temporal.PlainDate.from(
                    { year: Number(dateMatch[1]), month: Number(dateMatch[2]), day: Number(dateMatch[3]) },
                    { overflow: 'reject' },
                ),
            };
        }
        const match = DATE_TIME.exec(value);
        if (!match) return null;
        const local = Temporal.PlainDateTime.from({
            year: Number(match[1]), month: Number(match[2]), day: Number(match[3]),
            // A leap second (60) clamps rather than failing the event.
            hour: Number(match[4]), minute: Number(match[5]), second: Math.min(59, Number(match[6])),
        }, { overflow: 'reject' });
        const utc = match[7] === 'Z';
        return { kind: 'datetime', local, utc, tzid: utc ? null : params.TZID ?? null };
    } catch {
        return null;
    }
}

function parseDateList(property: IcsProperty): IcsDateValue[] {
    const out: IcsDateValue[] = [];
    for (const part of property.value.split(',')) {
        const parsed = parseDateValue(part, property.params);
        if (parsed) out.push(parsed);
    }
    return out;
}

function parseDuration(value: string): Temporal.Duration | null {
    try {
        // RFC 5545 allows a leading sign and weeks mixed with nothing else; Temporal accepts both.
        return Temporal.Duration.from(value.trim());
    } catch {
        return null;
    }
}

function attendeeFrom(property: IcsProperty): IcsAttendee {
    const mailto = /^mailto:(.+)$/i.exec(property.value.trim());
    return {
        email: mailto ? mailto[1].trim().toLowerCase() : null,
        partstat: property.params.PARTSTAT?.toUpperCase() ?? null,
    };
}

function normalizeLocationText(raw: string): string {
    return raw
        .replace(/\s*\r?\n+\s*/g, ', ')
        .replace(/,\s*,+/g, ', ')
        .replace(/\s+/g, ' ')
        .trim();
}

function extractLocation(properties: IcsProperty[]): string {
    const locProp = properties.find(p => p.name === 'LOCATION');
    const direct = locProp ? normalizeLocationText(unescapeText(locProp.value)) : '';
    if (direct) return direct;
    const structured = properties.find(p => p.name === 'X-APPLE-STRUCTURED-LOCATION');
    if (!structured) return '';
    const address = structured.params['X-ADDRESS']
        ? normalizeLocationText(unescapeText(structured.params['X-ADDRESS']))
        : '';
    if (address) return address;
    const title = structured.params['X-TITLE']
        ? normalizeLocationText(unescapeText(structured.params['X-TITLE']))
        : '';
    return title;
}

function isClearlyBeforeWindow(event: IcsEvent, cutoffDate: Temporal.PlainDate): boolean {
    if (event.rrule || event.rdates.length > 0 || event.recurrenceId) return false;
    const endOrStart = event.dtend ?? (!event.duration ? event.dtstart : null);
    if (!endOrStart) return false;
    const eventDate = endOrStart.kind === 'date' ? endOrStart.date : endOrStart.local.toPlainDate();
    return Temporal.PlainDate.compare(eventDate, cutoffDate) < 0;
}

function buildEvent(properties: IcsProperty[]): IcsEvent | null {
    const first = (name: string) => properties.find(p => p.name === name);
    const uid = first('UID')?.value.trim();
    const dtstartProperty = first('DTSTART');
    if (!uid || !dtstartProperty) return null;
    const dtstart = parseDateValue(dtstartProperty.value, dtstartProperty.params);
    if (!dtstart) return null;
    const dtendProperty = first('DTEND');
    const durationProperty = first('DURATION');
    const recurrenceProperty = first('RECURRENCE-ID');
    const text = (name: string) => {
        const property = first(name);
        return property ? unescapeText(property.value).trim() : '';
    };
    return {
        uid,
        summary: text('SUMMARY'),
        description: text('DESCRIPTION'),
        location: extractLocation(properties),
        status: first('STATUS')?.value.trim().toUpperCase() ?? null,
        transp: first('TRANSP')?.value.trim().toUpperCase() ?? null,
        dtstart,
        dtend: dtendProperty ? parseDateValue(dtendProperty.value, dtendProperty.params) : null,
        duration: durationProperty ? parseDuration(durationProperty.value) : null,
        rrule: first('RRULE')?.value.trim() ?? null,
        exdates: properties.filter(p => p.name === 'EXDATE').flatMap(parseDateList),
        rdates: properties.filter(p => p.name === 'RDATE' && p.params.VALUE?.toUpperCase() !== 'PERIOD').flatMap(parseDateList),
        recurrenceId: recurrenceProperty ? parseDateValue(recurrenceProperty.value, recurrenceProperty.params) : null,
        thisAndFuture: recurrenceProperty?.params.RANGE?.toUpperCase() === 'THISANDFUTURE',
        attendees: properties.filter(p => p.name === 'ATTENDEE').map(attendeeFrom),
    };
}

export interface IcsParseOptions {
    /**
     * When set, non-recurring events that ended well before this instant are discarded while
     * scanning so long-lived calendars (iCloud, Google, Outlook) do not hit `ICS_MAX_EVENTS`
     * on historical entries before reaching upcoming events.
     */
    windowStart?: Temporal.Instant;
}

/**
 * Reads every top-level VEVENT. Nested components (VALARM) are skipped so their properties never
 * leak into the event. Raw text is not retained beyond the returned fields.
 */
export function parseIcs(text: string, options: IcsParseOptions = {}): IcsParseResult {
    const events: IcsEvent[] = [];
    let malformed = 0;
    let truncated = false;
    let current: IcsProperty[] | null = null;
    let nestedDepth = 0;
    // Use a 2-day buffer before windowStart so any timezone offset (up to UTC±14) is safely preserved.
    const cutoffDate = options.windowStart
        ? options.windowStart.toZonedDateTimeISO('UTC').toPlainDate().subtract({ days: 2 })
        : null;
    for (const line of unfoldLines(text)) {
        if (!line) continue;
        const property = parseContentLine(line);
        if (!property) continue;
        if (property.name === 'BEGIN') {
            const component = property.value.trim().toUpperCase();
            if (current) nestedDepth += 1;
            else if (component === 'VEVENT') {
                if (events.length >= ICS_MAX_EVENTS) {
                    truncated = true;
                    break;
                }
                current = [];
                nestedDepth = 0;
            }
            continue;
        }
        if (property.name === 'END' && current) {
            if (nestedDepth > 0) {
                nestedDepth -= 1;
                continue;
            }
            if (property.value.trim().toUpperCase() === 'VEVENT') {
                const event = buildEvent(current);
                if (event) {
                    if (!cutoffDate || !isClearlyBeforeWindow(event, cutoffDate)) {
                        events.push(event);
                    }
                } else {
                    malformed += 1;
                }
                current = null;
            }
            continue;
        }
        if (current && nestedDepth === 0) current.push(property);
    }
    return { events, malformed, truncated };
}
