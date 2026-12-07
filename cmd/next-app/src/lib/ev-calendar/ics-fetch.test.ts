import { describe, expect, it } from 'vitest';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import {
    CalendarUrlError,
    createGuardedLookup,
    defaultIcsTransport,
    fetchIcs,
    IcsFetchError,
    isBlockedAddress,
    normalizeCalendarUrl,
    type IcsTransport,
    type IcsTransportResponse,
} from './ics-fetch';

describe('normalizeCalendarUrl', () => {
    it('rewrites webcal to https and keeps the secret path and query', () => {
        expect(normalizeCalendarUrl(' webcal://p01-caldav.icloud.com/published/2/abc?x=1 ').href)
            .toBe('https://p01-caldav.icloud.com/published/2/abc?x=1');
        expect(normalizeCalendarUrl('WEBCAL://example.com/a.ics').href).toBe('https://example.com/a.ics');
        expect(normalizeCalendarUrl('https://calendar.google.com/calendar/ical/x/private-y/basic.ics').protocol).toBe('https:');
    });

    it.each([
        ['http://example.com/a.ics', 'not_https'],
        ['ftp://example.com/a.ics', 'not_https'],
        ['file:///etc/passwd', 'not_https'],
        ['not a url', 'invalid_url'],
        ['https://user:pass@example.com/a.ics', 'credentials_in_url'],
        ['https://127.0.0.1/a.ics', 'blocked_address'],
        ['https://[::1]/a.ics', 'blocked_address'],
        ['https://10.1.2.3/a.ics', 'blocked_address'],
        ['https://169.254.169.254/latest/meta-data', 'blocked_address'],
        ['https://[::ffff:192.168.0.1]/a.ics', 'blocked_address'],
        ['https://0x7f000001/a.ics', 'blocked_address'],
    ])('rejects %s (%s)', (input, code) => {
        try {
            normalizeCalendarUrl(input);
            expect.unreachable();
        } catch (error) {
            expect(error).toBeInstanceOf(CalendarUrlError);
            expect((error as CalendarUrlError).code).toBe(code);
        }
    });
});

describe('isBlockedAddress', () => {
    it.each([
        '0.0.0.0', '10.0.0.1', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255',
        '192.0.0.8', '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
        '::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
        '64:ff9b::a00:1', '2002:c0a8:0101::1', 'not-an-ip',
    ])('blocks %s', ip => {
        expect(isBlockedAddress(ip)).toBe(true);
    });

    it.each(['8.8.8.8', '17.253.144.10', '172.32.0.1', '2607:f8b0:4005:80a::200e', '::ffff:8.8.8.8'])('allows %s', ip => {
        expect(isBlockedAddress(ip)).toBe(false);
    });
});

describe('createGuardedLookup', () => {
    const run = (resolved: { address: string; family: number }[], all: boolean) =>
        new Promise<{ error: Error | null; result: unknown }>(resolve => {
            const lookup = createGuardedLookup(async () => resolved);
            lookup('calendar.example.com', { all }, (error, address, family) =>
                resolve({ error, result: all ? address : { address, family } }));
        });

    it('passes public addresses through in both callback shapes', async () => {
        const public4 = { address: '17.253.144.10', family: 4 };
        expect(await run([public4], true)).toEqual({ error: null, result: [public4] });
        expect(await run([public4], false)).toEqual({ error: null, result: public4 });
    });

    it('refuses a host when any resolved address is private (DNS rebinding)', async () => {
        const { error } = await run([{ address: '17.253.144.10', family: 4 }, { address: '10.0.0.5', family: 4 }], true);
        expect(error).toBeInstanceOf(IcsFetchError);
        expect((error as IcsFetchError).code).toBe('blocked_address');
    });
});

function response(status: number, body: string | Buffer = '', headers: Record<string, string> = {}): IcsTransportResponse {
    const bytes = typeof body === 'string' ? Buffer.from(body) : body;
    return {
        status,
        headers,
        body: (async function* () {
            // Chunked so the size cap is checked mid-stream.
            for (let i = 0; i < bytes.length; i += 1024) yield bytes.subarray(i, i + 1024);
        })(),
        cancel: () => undefined,
    };
}

describe('fetchIcs', () => {
    const ICS = 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n';

    it('returns the body with validators, sending conditional headers', async () => {
        const seen: Record<string, string>[] = [];
        const transport: IcsTransport = async (_url, headers) => {
            seen.push(headers);
            return response(200, ICS, { etag: '"v2"', 'last-modified': 'Mon, 07 Dec 2026 10:00:00 GMT' });
        };
        const result = await fetchIcs('webcal://example.com/a.ics', {
            etag: '"v1"', lastModified: 'Sun, 06 Dec 2026 10:00:00 GMT', transport,
        });
        expect(result).toEqual({ status: 'ok', body: ICS, etag: '"v2"', lastModified: 'Mon, 07 Dec 2026 10:00:00 GMT' });
        expect(seen[0]['if-none-match']).toBe('"v1"');
        expect(seen[0]['if-modified-since']).toBe('Sun, 06 Dec 2026 10:00:00 GMT');
    });

    it('reports 304 as not modified and keeps the previous validators', async () => {
        const transport: IcsTransport = async () => response(304);
        expect(await fetchIcs('https://example.com/a.ics', { etag: '"v1"', transport }))
            .toEqual({ status: 'not_modified', etag: '"v1"', lastModified: null });
    });

    it('follows a bounded number of redirects, re-checking each target', async () => {
        const hops: string[] = [];
        const transport: IcsTransport = async url => {
            hops.push(url.href);
            if (url.pathname === '/a.ics') return response(302, '', { location: '/b.ics' });
            return response(200, ICS);
        };
        await expect(fetchIcs('https://example.com/a.ics', { transport })).resolves.toMatchObject({ status: 'ok' });
        expect(hops).toEqual(['https://example.com/a.ics', 'https://example.com/b.ics']);

        const toPrivate: IcsTransport = async () => response(301, '', { location: 'https://192.168.1.1/x.ics' });
        await expect(fetchIcs('https://example.com/a.ics', { transport: toPrivate }))
            .rejects.toMatchObject({ code: 'blocked_address' });

        const toHttp: IcsTransport = async () => response(301, '', { location: 'http://example.com/x.ics' });
        await expect(fetchIcs('https://example.com/a.ics', { transport: toHttp })).rejects.toMatchObject({ code: 'not_https' });

        const loop: IcsTransport = async () => response(302, '', { location: '/again' });
        await expect(fetchIcs('https://example.com/a.ics', { transport: loop })).rejects.toMatchObject({ code: 'too_many_redirects' });
    });

    it('caps the body size, including after decompression', async () => {
        const big = 'X'.repeat(4096);
        const transport: IcsTransport = async () => response(200, big);
        await expect(fetchIcs('https://example.com/a.ics', { transport, maxBytes: 2048 })).rejects.toMatchObject({ code: 'too_large' });

        const declared: IcsTransport = async () => response(200, 'small', { 'content-length': '99999999' });
        await expect(fetchIcs('https://example.com/a.ics', { transport: declared })).rejects.toMatchObject({ code: 'too_large' });
    });

    it('times out a slow server', async () => {
        const transport: IcsTransport = (_url, _headers, signal) => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(signal.reason));
        });
        await expect(fetchIcs('https://example.com/a.ics', { transport, timeoutMs: 20 })).rejects.toMatchObject({ code: 'timeout' });
    });

    it('surfaces HTTP errors with their status', async () => {
        const transport: IcsTransport = async () => response(404, 'nope');
        await expect(fetchIcs('https://example.com/a.ics', { transport })).rejects.toMatchObject({ code: 'http_error', httpStatus: 404 });
    });
});

describe('defaultIcsTransport', () => {
    it('refuses to connect to a host that resolves to loopback', async () => {
        const controller = new AbortController();
        await expect(defaultIcsTransport(new URL('https://localhost:9/a.ics'), {}, controller.signal))
            .rejects.toMatchObject({ code: 'blocked_address' });
    });

    it('decompresses gzip bodies', async () => {
        const { decodeBody } = await import('./ics-fetch');
        const chunks: Buffer[] = [];
        for await (const chunk of decodeBody(Readable.from([gzipSync('BEGIN:VCALENDAR')]), 'gzip')) {
            chunks.push(Buffer.from(chunk));
        }
        expect(Buffer.concat(chunks).toString()).toBe('BEGIN:VCALENDAR');
    });

    it('destroys the raw response when the decoded stream is cancelled', async () => {
        const { decodeBody } = await import('./ics-fetch');
        const source = new Readable({ read() { /* never ends */ } });
        source.push(gzipSync('BEGIN:VCALENDAR'));
        const decoded = decodeBody(source, 'gzip');
        decoded.destroy();
        await new Promise(resolve => setImmediate(resolve));
        expect(source.destroyed).toBe(true);
    });
});
