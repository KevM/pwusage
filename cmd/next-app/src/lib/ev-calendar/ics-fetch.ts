import { lookup as dnsLookup } from 'node:dns/promises';
import https from 'node:https';
import type { IncomingMessage } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { pipeline, type Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

// Safe fetch of a subscribed `.ics` calendar. The URL is user-supplied and fetched from our
// servers, so every hop is HTTPS-only, every resolved address must be public (checked at connect
// time, so DNS rebinding cannot slip a private address in after validation), and the response is
// bounded in time and size. Never log the URL: its path is the calendar's secret.

export const ICS_FETCH_TIMEOUT_MS = 15_000;
export const ICS_MAX_BYTES = 15 * 1024 * 1024;
export const ICS_MAX_REDIRECTS = 5;

export type CalendarUrlErrorCode = 'invalid_url' | 'not_https' | 'credentials_in_url' | 'blocked_address';

/** The calendar URL itself is unusable; tell the user to check the link. */
export class CalendarUrlError extends Error {
    constructor(readonly code: CalendarUrlErrorCode, message: string) {
        super(message);
        this.name = 'CalendarUrlError';
    }
}

export type IcsFetchErrorCode =
    | CalendarUrlErrorCode
    | 'timeout'
    | 'too_large'
    | 'too_many_redirects'
    | 'http_error'
    | 'network';

export class IcsFetchError extends Error {
    constructor(readonly code: IcsFetchErrorCode, message: string, readonly httpStatus?: number) {
        super(message);
        this.name = 'IcsFetchError';
    }
}

// Every range that is not ordinary public unicast (RFC 6890 special-purpose registries). IPv4-mapped
// IPv6 addresses are checked against the IPv4 rules by BlockList itself.
const BLOCKED = new BlockList();
for (const [network, prefix] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
    ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) BLOCKED.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
    // ::/96 also covers :: and ::1 and the deprecated IPv4-compatible form.
    ['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32],
    ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
] as const) BLOCKED.addSubnet(network, prefix, 'ipv6');

/** True for anything that is not a public unicast IP literal, including malformed input. */
export function isBlockedAddress(address: string): boolean {
    const family = isIP(address);
    if (family === 4) return BLOCKED.check(address, 'ipv4');
    if (family === 6) return BLOCKED.check(address, 'ipv6');
    return true;
}

/**
 * Parses a pasted calendar link: trims, rewrites `webcal://` to `https://`, requires HTTPS,
 * refuses embedded credentials and private IP literals. Hostnames are checked again at connect.
 */
export function normalizeCalendarUrl(input: string): URL {
    const stripped = input.trim().replace(/^[<"']+|[>"']+$/g, '').trim();
    const trimmed = stripped.replace(/^webcals?:\/\//i, 'https://');
    let url: URL;
    try {
        url = new URL(trimmed);
    } catch {
        throw new CalendarUrlError('invalid_url', 'Calendar link is not a valid URL');
    }
    assertFetchableUrl(url);
    return url;
}

function assertFetchableUrl(url: URL): void {
    if (url.protocol !== 'https:') throw new CalendarUrlError('not_https', 'Calendar link must use https');
    if (url.username || url.password) throw new CalendarUrlError('credentials_in_url', 'Calendar link must not embed a password');
    // Node skips the lookup hook for IP literals, so they are checked here.
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(host) && isBlockedAddress(host)) throw new CalendarUrlError('blocked_address', 'Calendar host is not public');
}

export interface ResolvedAddress {
    address: string;
    family: number;
}

type LookupCallback = (error: Error | null, address: string | ResolvedAddress[], family?: number) => void;
export type GuardedLookup = (hostname: string, options: { all?: boolean }, callback: LookupCallback) => void;

/**
 * A `net.connect` lookup hook that refuses the host when any resolved address is private.
 * Refusing on any (not just the first) closes the gap where a rebinding DNS server mixes a
 * public and a private answer.
 */
export function createGuardedLookup(
    resolveAll: (hostname: string) => Promise<ResolvedAddress[]> = hostname => dnsLookup(hostname, { all: true }),
): GuardedLookup {
    return (hostname, options, callback) => {
        resolveAll(hostname).then(
            addresses => {
                if (addresses.length === 0 || addresses.some(entry => isBlockedAddress(entry.address))) {
                    callback(new IcsFetchError('blocked_address', 'Calendar host is not public'), '', 0);
                    return;
                }
                if (options.all) callback(null, addresses);
                else callback(null, addresses[0].address, addresses[0].family);
            },
            () => callback(new IcsFetchError('network', 'Calendar host did not resolve'), '', 0),
        );
    };
}

export interface IcsTransportResponse {
    status: number;
    /** Lowercase header names. */
    headers: Record<string, string | undefined>;
    /** Decoded (decompressed) body bytes. */
    body: AsyncIterable<Uint8Array>;
    /** Stops reading and frees the connection. */
    cancel(): void;
}

/** One HTTPS GET without following redirects. Injectable so the fetch rules can be tested offline. */
export type IcsTransport = (url: URL, headers: Record<string, string>, signal: AbortSignal) => Promise<IcsTransportResponse>;

/**
 * Wraps a raw body in the decompressor its Content-Encoding names; unknown encodings pass through.
 * The two are joined with `pipeline`, so destroying the decoded stream also destroys the source.
 * No cumulative cap here: zlib's `maxOutputLength` does not bound stream output, so `readCapped`
 * counts decoded bytes as they arrive and stops at the limit.
 */
export function decodeBody(body: Readable, encoding: string | undefined): Readable {
    const name = encoding?.trim().toLowerCase();
    const decoder = name === 'gzip' || name === 'x-gzip' ? createGunzip()
        : name === 'deflate' ? createInflate()
            : name === 'br' ? createBrotliDecompress()
                : null;
    if (!decoder) return body;
    // Errors surface to the reader through the destroyed decoder.
    return pipeline(body, decoder, () => undefined);
}

const guardedLookup = createGuardedLookup();

/** The production transport: node:https with the guarded lookup, so the check happens at connect. */
export const defaultIcsTransport: IcsTransport = (url, headers, signal) =>
    new Promise((resolve, reject) => {
        const request = https.request(url, {
            method: 'GET',
            headers,
            signal,
            agent: false,
            lookup: guardedLookup as unknown as https.RequestOptions['lookup'],
        }, (res: IncomingMessage) => {
            const responseHeaders: Record<string, string | undefined> = {};
            for (const [name, value] of Object.entries(res.headers)) {
                responseHeaders[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
            }
            const decoded = decodeBody(res, responseHeaders['content-encoding']);
            resolve({
                status: res.statusCode ?? 0,
                headers: responseHeaders,
                body: decoded,
                cancel: () => {
                    decoded.destroy();
                    res.destroy();
                },
            });
        });
        request.on('error', error => reject(error));
        request.end();
    });

export type IcsFetchResult =
    | { status: 'ok'; body: string; etag: string | null; lastModified: string | null }
    | { status: 'not_modified'; etag: string | null; lastModified: string | null };

export interface IcsFetchOptions {
    etag?: string | null;
    lastModified?: string | null;
    transport?: IcsTransport;
    timeoutMs?: number;
    maxBytes?: number;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function asFetchError(error: unknown, signal: AbortSignal): IcsFetchError {
    if (error instanceof IcsFetchError) return error;
    if (error instanceof CalendarUrlError) return new IcsFetchError(error.code, error.message);
    if (signal.aborted) return new IcsFetchError('timeout', 'Calendar took too long to respond');
    // A refused lookup surfaces wrapped by the socket layer on some Node versions.
    const cause = (error as { cause?: unknown } | null)?.cause;
    if (cause instanceof IcsFetchError) return cause;
    return new IcsFetchError('network', 'Calendar could not be reached');
}

/**
 * Fetches a calendar with conditional-GET validators. Resolves `not_modified` on 304 so the caller
 * can skip parsing (and Apple Maps calls) entirely.
 */
export async function fetchIcs(rawUrl: string, options: IcsFetchOptions = {}): Promise<IcsFetchResult> {
    const transport = options.transport ?? defaultIcsTransport;
    const maxBytes = options.maxBytes ?? ICS_MAX_BYTES;
    const controller = new AbortController();
    const timer = setTimeout(
        () => controller.abort(new IcsFetchError('timeout', 'Calendar took too long to respond')),
        options.timeoutMs ?? ICS_FETCH_TIMEOUT_MS,
    );
    const { signal } = controller;
    try {
        let url = normalizeCalendarUrl(rawUrl);
        for (let hop = 0; ; hop += 1) {
            const headers: Record<string, string> = {
                accept: 'text/calendar, text/plain;q=0.9, */*;q=0.1',
                'accept-encoding': 'gzip, deflate, br',
                'user-agent': 'PWUsage-Calendar/1.0',
            };
            if (options.etag) headers['if-none-match'] = options.etag;
            if (options.lastModified) headers['if-modified-since'] = options.lastModified;
            if (!options.etag && !options.lastModified) headers['cache-control'] = 'no-cache';

            const response = await raceAbort(transport(url, headers, signal), signal);
            if (REDIRECT_STATUSES.has(response.status)) {
                response.cancel();
                const location = response.headers.location;
                if (!location) throw new IcsFetchError('http_error', 'Calendar redirect had no location', response.status);
                if (hop >= ICS_MAX_REDIRECTS) throw new IcsFetchError('too_many_redirects', 'Calendar redirected too many times');
                url = new URL(location, url);
                assertFetchableUrl(url);
                continue;
            }
            if (response.status === 304) {
                response.cancel();
                return { status: 'not_modified', etag: options.etag ?? null, lastModified: options.lastModified ?? null };
            }
            if (response.status < 200 || response.status >= 300) {
                response.cancel();
                throw new IcsFetchError('http_error', `Calendar responded ${response.status}`, response.status);
            }
            const declared = Number(response.headers['content-length']);
            if (Number.isFinite(declared) && declared > maxBytes) {
                response.cancel();
                throw new IcsFetchError('too_large', 'Calendar is too large');
            }
            const body = await raceAbort(readCapped(response, maxBytes), signal);
            return {
                status: 'ok',
                body,
                etag: response.headers.etag ?? null,
                lastModified: response.headers['last-modified'] ?? null,
            };
        }
    } catch (error) {
        throw asFetchError(error, signal);
    } finally {
        clearTimeout(timer);
    }
}

async function readCapped(response: IcsTransportResponse, maxBytes: number): Promise<string> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const chunk of response.body) {
        total += chunk.byteLength;
        if (total > maxBytes) {
            response.cancel();
            throw new IcsFetchError('too_large', 'Calendar is too large');
        }
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) return Promise.reject(signal.reason);
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(
            value => { signal.removeEventListener('abort', onAbort); resolve(value); },
            error => { signal.removeEventListener('abort', onAbort); reject(error); },
        );
    });
}
