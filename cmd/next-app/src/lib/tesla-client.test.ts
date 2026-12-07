import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeslaClient, TeslaApiError, TeslaAuthError, TeslaRateLimitError, TeslaRegionError, isTeslaAuthError } from './tesla-client';
import { errorFields } from './observability';

function makeJsonResponse<T>(payload: T): Response {
    return {
        ok: true,
        status: 200,
        json: async () => payload,
        text: async () => JSON.stringify(payload),
    } as unknown as Response;
}

function make429Response(retryAfter?: string): Response {
    const headers = new Headers();
    if (retryAfter !== undefined) headers.set('Retry-After', retryAfter);
    return {
        ok: false,
        status: 429,
        headers,
        json: async () => ({}),
        text: async () => 'rate limited',
    } as unknown as Response;
}

function make401Response(): Response {
    return {
        ok: false,
        status: 401,
        headers: new Headers(),
        json: async () => ({}),
        text: async () => 'unauthorized',
    } as unknown as Response;
}

describe('TeslaClient rate limiting (429)', () => {
    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('retries after a 429, waiting the Retry-After interval, then returns the result', async () => {
        vi.useFakeTimers();
        const fetchMock = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(make429Response('1'))
            .mockResolvedValueOnce(makeJsonResponse({ response: [], count: 0 }));

        const client = new TeslaClient({ accessToken: 'tok' });
        const promise = client.getProducts();

        await vi.advanceTimersByTimeAsync(1000);
        const result = await promise;

        expect(result).toEqual([]);
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('refreshes the token when a 429 retry returns 401, then succeeds', async () => {
        vi.useFakeTimers();
        const fetchMock = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(make429Response('1'))                        // initial -> 429
            .mockResolvedValueOnce(make401Response())                          // retry after backoff -> 401
            .mockResolvedValueOnce(makeJsonResponse({ response: [], count: 0 })); // retry after refresh -> 200

        const tokenRefreshHandler = vi.fn().mockResolvedValue({
            access_token: 'new-access',
            refresh_token: 'new-refresh',
        });
        const onTokenUpdate = vi.fn();

        const client = new TeslaClient({
            accessToken: 'tok',
            refreshToken: 'refresh-tok',
            tokenRefreshHandler,
            onTokenUpdate,
        });
        const promise = client.getProducts();

        await vi.advanceTimersByTimeAsync(1000);
        const result = await promise;

        expect(result).toEqual([]);
        expect(tokenRefreshHandler).toHaveBeenCalledWith('refresh-tok');
        expect(onTokenUpdate).toHaveBeenCalledWith('new-access', 'new-refresh');
        expect(fetchMock).toHaveBeenCalledTimes(3);

        // The final request must use the refreshed access token.
        const lastCall = fetchMock.mock.calls[2] as [string, RequestInit];
        const headers = lastCall[1].headers as Record<string, string>;
        expect(headers.Authorization).toBe('Bearer new-access');
    });

    it('surfaces the error when refresh fails on a 401 after a 429 retry', async () => {
        vi.useFakeTimers();
        const fetchMock = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(make429Response('1')) // initial -> 429
            .mockResolvedValueOnce(make401Response());   // retry after backoff -> 401

        const tokenRefreshHandler = vi.fn().mockRejectedValue(new Error('refresh boom'));
        const onTokenError = vi.fn();

        const client = new TeslaClient({
            accessToken: 'tok',
            refreshToken: 'refresh-tok',
            tokenRefreshHandler,
            onTokenError,
        });
        const promise = client.getProducts();
        const assertion = expect(promise).rejects.toMatchObject({ name: 'Error', message: 'refresh boom' });

        await vi.advanceTimersByTimeAsync(1000);
        await assertion;

        expect(tokenRefreshHandler).toHaveBeenCalledTimes(1);
        expect(onTokenError).toHaveBeenCalledTimes(1);
        // initial + one 429 retry; refresh failure stops further requests
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('throws after exhausting retries when 429 persists', async () => {
        vi.useFakeTimers();
        const fetchMock = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValue(make429Response('0'));

        const client = new TeslaClient({ accessToken: 'tok' });
        const promise = client.getProducts();
        const assertion = expect(promise).rejects.toThrow(/429/);

        await vi.advanceTimersByTimeAsync(60_000);
        await assertion;

        // 1 initial attempt + 2 retries
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });
});

describe('TeslaClient surfaced rate limits', () => {
    const NOW = new Date('2026-11-02T12:00:00Z');

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(NOW);
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    const surfaced = () => new TeslaClient({ accessToken: 'tok', rateLimit: 'surface' });

    async function rejection(retryAfter?: string): Promise<TeslaRateLimitError> {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(make429Response(retryAfter));
        const error = await surfaced().getProducts().catch((e: unknown) => e);
        expect(error).toBeInstanceOf(TeslaRateLimitError);
        return error as TeslaRateLimitError;
    }

    it('throws on the first 429 without sleeping or retrying', async () => {
        const error = await rejection('120');
        expect(globalThis.fetch).toHaveBeenCalledTimes(1);
        expect(error.retryAt).toEqual(new Date(+NOW + 120_000));
        expect(error.retryAfterSource).toBe('header');
        expect(error.message).toMatch(/429/);
    });

    it('keeps a wait longer than the internal retry cap', async () => {
        expect((await rejection('3600')).retryAt).toEqual(new Date(+NOW + 3_600_000));
    });

    it('reads an HTTP-date Retry-After', async () => {
        const error = await rejection('Mon, 02 Nov 2026 12:10:00 GMT');
        expect(error.retryAt).toEqual(new Date('2026-11-02T12:10:00Z'));
        expect(error.retryAfterSource).toBe('header');
    });

    it.each([undefined, 'soon', '-5', '1.5', ''])('falls back, and says so, for Retry-After %s', async header => {
        const error = await rejection(header);
        expect(error.retryAfterSource).toBe('fallback');
        expect(error.retryAt).toEqual(new Date(+NOW + 60_000));
    });

    it('treats a past HTTP-date as retry now', async () => {
        const error = await rejection('Mon, 02 Nov 2026 11:00:00 GMT');
        expect(error.retryAt).toEqual(NOW);
        expect(error.retryAfterSource).toBe('header');
    });

    it('caps an absurd delay at one day', async () => {
        expect((await rejection(String(30 * 86_400))).retryAt).toEqual(new Date(+NOW + 86_400_000));
    });

    it('also types the error once default-mode retries are exhausted', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(make429Response('0'));
        const promise = new TeslaClient({ accessToken: 'tok' }).getProducts().catch((e: unknown) => e);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(await promise).toBeInstanceOf(TeslaRateLimitError);
    });
});

describe('TeslaClient request deadlines', () => {
    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    function hangUntilAborted(): void {
        vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise<Response>(() => {}));
    }

    async function expectDeadline(
        call: (client: TeslaClient) => Promise<unknown>,
    ): Promise<void> {
        const timeout = new AbortController();
        const timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timeout.signal);
        hangUntilAborted();

        const promise = call(new TeslaClient({ accessToken: 'tok' }));
        promise.catch(() => undefined);

        expect(timeoutSpy).toHaveBeenCalledWith(8000);
        const assertion = expect(promise).rejects.toThrow(/timed out/i);
        timeout.abort(new DOMException('The operation timed out.', 'TimeoutError'));
        await assertion;
    }

    it('bounds getUserInfo with a per-request deadline', async () => {
        await expectDeadline((client) => client.getUserInfo());
    });

    it('bounds getProducts with a per-request deadline', async () => {
        await expectDeadline((client) => client.getProducts());
    });

    it('bounds getEnergySiteInfo, which ensureSite calls for every site', async () => {
        await expectDeadline((client) => client.getEnergySiteInfo('123'));
    });
});

describe('TeslaClient.getSoeHistory', () => {
    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('calls Tesla calendar_history with kind=soe and returns time_series', async () => {
        const fetchMock = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValue(makeJsonResponse({
                response: {
                    time_series: [
                        { timestamp: '2026-02-16T00:00:00-06:00', soe: 52 },
                        { timestamp: '2026-02-16T00:05:00-06:00', percentage_charged: 53 },
                    ],
                },
            }));

        const client = new TeslaClient({ accessToken: 'test-access-token' });
        const siteId = '2252268092126997';
        const start = new Date('2026-02-16T06:00:00.000Z');
        const end = new Date('2026-02-16T15:06:03.000Z');

        const rows = await client.getSoeHistory(siteId, start, end, 'day', 'America/Chicago');

        expect(rows).toEqual([
            { timestamp: '2026-02-16T00:00:00-06:00', percentage_charged: 52 },
            { timestamp: '2026-02-16T00:05:00-06:00', percentage_charged: 53 },
        ]);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        const [requestUrl, options] = fetchMock.mock.calls[0] as [string, RequestInit];
        const parsed = new URL(requestUrl);
        expect(parsed.pathname).toBe(`/api/1/energy_sites/${siteId}/calendar_history`);
        expect(parsed.searchParams.get('kind')).toBe('soe');
        expect(parsed.searchParams.get('period')).toBe('day');
        expect(parsed.searchParams.get('time_zone')).toBe('America/Chicago');
        expect(parsed.searchParams.get('start_date')).toMatch(/^2026-02-16T00:00:00-06:00$/);
        expect(parsed.searchParams.get('end_date')).toMatch(/^2026-02-16T09:06:03-06:00$/);

        const headers = options.headers as Record<string, string>;
        expect(headers.Authorization).toBe('Bearer test-access-token');
    });
});

// Shapes observed from Tesla (Harrison, 2026-10-25): a day with no data answers
// energy with an empty serial_number and no time_series, and SOE with "".
const EMPTY_DAY_ENERGY = { response: { serial_number: '', period: 'day', SmartBreakerEnergyLogs: null } };
const EMPTY_DAY_SOE = { response: '' };

describe('TeslaClient calendar_history response validation', () => {
    const start = new Date('2026-02-16T06:00:00.000Z');
    const end = new Date('2026-02-17T05:59:59.000Z');
    const client = () => new TeslaClient({ accessToken: 'test-access-token' });
    const answer = (payload: unknown) => vi.spyOn(globalThis, 'fetch').mockResolvedValue(makeJsonResponse(payload));

    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('treats Tesla\'s no-data day answers as empty', async () => {
        answer(EMPTY_DAY_ENERGY);
        await expect(client().getEnergyHistory('1', start, end, 'day', 'America/Chicago')).resolves.toEqual([]);
        vi.restoreAllMocks();
        vi.spyOn(console, 'log').mockImplementation(() => {});
        answer(EMPTY_DAY_SOE);
        await expect(client().getSoeHistory('1', start, end, 'day', 'America/Chicago')).resolves.toEqual([]);
    });

    it('keeps an explicit empty time_series as empty', async () => {
        answer({ response: { serial_number: 'X', time_series: [] } });
        await expect(client().getEnergyHistory('1', start, end, 'day', 'America/Chicago')).resolves.toEqual([]);
        await expect(client().getSoeHistory('1', start, end, 'day', 'America/Chicago')).resolves.toEqual([]);
    });

    it.each([
        ['no response', {}],
        ['an empty response object', { response: {} }],
        ['a site serial without time_series', { response: { serial_number: 'X', period: 'day' } }],
        ['a non-array time_series', { response: { serial_number: 'X', time_series: null } }],
        ['a string response', { response: 'oops' }],
    ])('rejects an energy answer with %s', async (_label, payload) => {
        answer(payload);
        await expect(client().getEnergyHistory('1', start, end, 'day', 'America/Chicago')).rejects.toThrow(/Malformed Tesla energy history/);
    });

    it.each([
        ['energy', { response: { error: 'invalid_grant', time_series: null } }],
        ['energy', { response: { error: 'login_required' } }],
        ['soe', { response: 'invalid authentication' }],
    ] as const)('keeps a malformed %s answer that quotes an auth error non-terminal', async (kind, payload) => {
        // isTeslaAuthError matches message substrings, and a terminal error revokes the owner
        // (DesignDecisions.md, "Terminal vs transient failures"): the body must not reach the message.
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        answer(payload);
        const c = client();
        const error = await (kind === 'energy'
            ? c.getEnergyHistory('1', start, end, 'day', 'America/Chicago')
            : c.getSoeHistory('1', start, end, 'day', 'America/Chicago')).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(Error);
        expect(isTeslaAuthError(error)).toBe(false);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('Malformed'), JSON.stringify(payload).substring(0, 200));
    });

    it.each([
        ['no response', {}],
        ['an empty response object', { response: {} }],
        ['the energy no-data shape', EMPTY_DAY_ENERGY],
        ['a non-array time_series', { response: { serial_number: 'X', time_series: {} } }],
        ['a non-empty string response', { response: 'oops' }],
    ])('rejects an SOE answer with %s', async (_label, payload) => {
        answer(payload);
        await expect(client().getSoeHistory('1', start, end, 'day', 'America/Chicago')).rejects.toThrow(/Malformed Tesla SOE history/);
    });
});

describe('TeslaClient.setBackupReserve', () => {
    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('POSTs backup_reserve_percent to the energy site backup endpoint and returns the command response', async () => {
        // Shape mirrors the live Tesla response observed against a real site:
        // PascalCase keys, Code 200 (not the lowercase { code, message } in some docs).
        const fetchMock = vi
            .spyOn(globalThis, 'fetch')
            .mockResolvedValue(makeJsonResponse({ response: { Code: 200, Message: 'Backup reserve updated' } }));

        const client = new TeslaClient({ accessToken: 'test-access-token' });
        const siteId = '2252268092126997';

        const result = await client.setBackupReserve(siteId, 30);

        expect(result).toEqual({ Code: 200, Message: 'Backup reserve updated' });
        expect(fetchMock).toHaveBeenCalledTimes(1);

        const [requestUrl, options] = fetchMock.mock.calls[0] as [string, RequestInit];
        const parsed = new URL(requestUrl);
        expect(parsed.pathname).toBe(`/api/1/energy_sites/${siteId}/backup`);
        expect(options.method).toBe('POST');
        expect(JSON.parse(options.body as string)).toEqual({ backup_reserve_percent: 30 });

        const headers = options.headers as Record<string, string>;
        expect(headers.Authorization).toBe('Bearer test-access-token');
        expect(headers['Content-Type']).toBe('application/json');
    });

    it('rejects an invalid reserve percent without calling the API', async () => {
        const fetchMock = vi.spyOn(globalThis, 'fetch');
        const client = new TeslaClient({ accessToken: 'tok' });

        await expect(client.setBackupReserve('site', 150)).rejects.toThrow(/between 0 and 100/);
        await expect(client.setBackupReserve('site', -5)).rejects.toThrow(/between 0 and 100/);
        await expect(client.setBackupReserve('site', 42.5)).rejects.toThrow(/integer/);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

function make403Response(): Response {
    return {
        ok: false,
        status: 403,
        headers: new Headers(),
        json: async () => ({}),
        text: async () => 'forbidden',
    } as unknown as Response;
}

describe('TeslaClient authentication errors', () => {
    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('throws TeslaAuthError on HTTP 401 response', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(make401Response());
        const client = new TeslaClient({ accessToken: 'tok' });

        let thrownError: unknown;
        try {
            await client.getProducts();
        } catch (err) {
            thrownError = err;
        }

        expect(thrownError).toBeInstanceOf(TeslaAuthError);
        expect((thrownError as TeslaAuthError).status).toBe(401);
        expect(isTeslaAuthError(thrownError)).toBe(true);
    });

    it('throws TeslaAuthError on HTTP 403 response', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue(make403Response());
        const client = new TeslaClient({ accessToken: 'tok' });

        let thrownError: unknown;
        try {
            await client.getProducts();
        } catch (err) {
            thrownError = err;
        }

        expect(thrownError).toBeInstanceOf(TeslaAuthError);
        expect((thrownError as TeslaAuthError).status).toBe(403);
        expect(isTeslaAuthError(thrownError)).toBe(true);
    });

    it('throws TeslaApiError carrying the HTTP status for other failures', async () => {
        vi.spyOn(globalThis, 'fetch').mockResolvedValue({
            ok: false,
            status: 404,
            headers: new Headers(),
            json: async () => ({}),
            text: async () => 'not found',
        } as unknown as Response);
        const client = new TeslaClient({ accessToken: 'tok' });

        const thrownError = await client.getProducts().catch((err: unknown) => err);

        expect(thrownError).toBeInstanceOf(TeslaApiError);
        expect((thrownError as TeslaApiError).message).toBe('Tesla API Error: 404 not found');
        expect(isTeslaAuthError(thrownError)).toBe(false);
        // Logs get the status but never the message, which can echo Tesla's body.
        expect(errorFields(thrownError)).toEqual({ errorName: 'TeslaApiError', errorStatus: 404 });
    });

    it('does not classify arbitrary response text as credential rejection', () => {
        expect(isTeslaAuthError(new Error('Tesla API Error: 401 Unauthorized'))).toBe(false);
        expect(isTeslaAuthError(new Error('login_required'))).toBe(false);
        expect(isTeslaAuthError(new Error('some random error'))).toBe(false);
    });
});

describe('TeslaClient regional base URL', () => {
    const NA = 'https://fleet-api.prd.na.vn.cloud.tesla.com';
    const EU = 'https://fleet-api.prd.eu.vn.cloud.tesla.com';
    const outOfRegionBody = `{"response":null,"error":"user out of region, use base URL: ${EU}, see https://developer.tesla.com/docs/fleet-api#endpoints-and-regions","error_description":""}`;
    const partnerNotRegisteredBody = `{"response":null,"error":"Account abc must be registered in the current region ${EU}, please see https://developer.tesla.com/docs/fleet-api/getting-started/regions-countries"}`;

    function make421Response(body: string): Response {
        return {
            ok: false,
            status: 421,
            headers: new Headers(),
            json: async () => JSON.parse(body),
            text: async () => body,
        } as unknown as Response;
    }

    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('defaults to the North America host', async () => {
        const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(makeJsonResponse({ response: [], count: 0 }));
        const client = new TeslaClient({ accessToken: 'tok' });
        await client.getProducts();
        expect(fetchMock.mock.calls[0][0]).toBe(`${NA}/api/1/products`);
        expect(client.getBaseUrl()).toBe(NA);
    });

    it('uses a stored allowlisted host and ignores an unrecognized one', async () => {
        const fetchMock = vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(makeJsonResponse({ response: [], count: 0 }))
            .mockResolvedValueOnce(makeJsonResponse({ response: [], count: 0 }));
        await new TeslaClient({ accessToken: 'tok', baseUrl: EU }).getProducts();
        await new TeslaClient({ accessToken: 'tok', baseUrl: 'https://evil.example.com' }).getProducts();
        expect(fetchMock.mock.calls[0][0]).toBe(`${EU}/api/1/products`);
        expect(fetchMock.mock.calls[1][0]).toBe(`${NA}/api/1/products`);
    });

    it('on a 421 naming an allowlisted host, switches host, reports it, and retries once', async () => {
        const fetchMock = vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(make421Response(outOfRegionBody))
            .mockResolvedValueOnce(makeJsonResponse({ response: { email: 'eu@example.com' } }));
        const onBaseUrlChange = vi.fn();
        const client = new TeslaClient({ accessToken: 'tok', onBaseUrlChange });

        const info = await client.getUserInfo();

        expect(info.email).toBe('eu@example.com');
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock.mock.calls[0][0]).toBe(`${NA}/api/1/users/me`);
        expect(fetchMock.mock.calls[1][0]).toBe(`${EU}/api/1/users/me`);
        expect(client.getBaseUrl()).toBe(EU);
        expect(onBaseUrlChange).toHaveBeenCalledWith(EU);
    });

    it('does not follow a 421 naming an unrecognized host', async () => {
        const fetchMock = vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(make421Response('{"error":"user out of region, use base URL: https://evil.example.com"}'));
        const onBaseUrlChange = vi.fn();
        const client = new TeslaClient({ accessToken: 'tok', onBaseUrlChange });

        const error = await client.getUserInfo().catch((err: unknown) => err);

        expect(error).toBeInstanceOf(TeslaRegionError);
        expect((error as TeslaRegionError).kind).toBe('unknown');
        expect((error as Error).message).toContain('Tesla API Error: 421');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(onBaseUrlChange).not.toHaveBeenCalled();
        expect(client.getBaseUrl()).toBe(NA);
    });

    it('throws a region error instead of retrying when the partner app is not registered in the current region', async () => {
        const fetchMock = vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(make421Response(partnerNotRegisteredBody));
        const onBaseUrlChange = vi.fn();
        const client = new TeslaClient({ accessToken: 'tok', baseUrl: EU, onBaseUrlChange });

        const error = await client.getProducts().catch((err: unknown) => err);

        expect(error).toBeInstanceOf(TeslaRegionError);
        expect((error as TeslaRegionError).kind).toBe('partner-not-registered');
        expect((error as TeslaRegionError).host).toBe(EU);
        expect((error as Error).message).toContain('Tesla API Error: 421');
        expect((error as Error).message).not.toContain('Account abc');
        expect(isTeslaAuthError(error)).toBe(false);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(onBaseUrlChange).not.toHaveBeenCalled();
        expect(client.getBaseUrl()).toBe(EU);
    });

    it('retries a 421 only once', async () => {
        const naBody = outOfRegionBody.replace(EU, NA);
        const fetchMock = vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(make421Response(outOfRegionBody))
            .mockResolvedValueOnce(make421Response(naBody));
        const client = new TeslaClient({ accessToken: 'tok' });

        await expect(client.getProducts()).rejects.toThrow('Tesla API Error: 421');
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('retries every in-flight 421 even after another request already switched host', async () => {
        const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
            const url = String(input);
            if (!url.startsWith(EU)) return make421Response(outOfRegionBody);
            return makeJsonResponse({ response: [], count: 0 });
        });
        const onBaseUrlChange = vi.fn();
        const client = new TeslaClient({ accessToken: 'tok', onBaseUrlChange });

        await expect(Promise.all([client.getProducts(), client.getProducts()])).resolves.toEqual([[], []]);
        expect(fetchMock).toHaveBeenCalledTimes(4);
        expect(onBaseUrlChange).toHaveBeenCalledTimes(1);
    });

    it('resolveRegion adopts the users/region base URL', async () => {
        const fetchMock = vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(makeJsonResponse({ response: { region: 'eu', fleet_api_base_url: EU } }))
            .mockResolvedValueOnce(makeJsonResponse({ response: [], count: 0 }));
        const onBaseUrlChange = vi.fn();
        const client = new TeslaClient({ accessToken: 'tok', onBaseUrlChange });

        await expect(client.resolveRegion()).resolves.toBe(EU);
        await client.getProducts();

        expect(fetchMock.mock.calls[0][0]).toBe(`${NA}/api/1/users/region`);
        expect(fetchMock.mock.calls[1][0]).toBe(`${EU}/api/1/products`);
        expect(onBaseUrlChange).toHaveBeenCalledWith(EU);
    });

    it('resolveRegion keeps the current host when users/region returns an unrecognized URL', async () => {
        vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(makeJsonResponse({ response: { region: 'xx', fleet_api_base_url: 'https://evil.example.com' } }));
        const onBaseUrlChange = vi.fn();
        const client = new TeslaClient({ accessToken: 'tok', onBaseUrlChange });

        await expect(client.resolveRegion()).resolves.toBe(NA);
        expect(onBaseUrlChange).not.toHaveBeenCalled();
    });
});

describe('TeslaClient concurrent 401s on one client', () => {
    afterEach(() => vi.restoreAllMocks());

    it('refreshes once when parallel requests both hit an expired token', async () => {
        const live = { percentage_charged: 50 };
        let releaseFirst401!: () => void;
        const firstGate = new Promise<void>(resolve => { releaseFirst401 = resolve; });
        const seen: string[] = [];
        vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
            const auth = (init?.headers as Record<string, string>).Authorization;
            seen.push(auth);
            if (auth === 'Bearer access-A') {
                // The second request's 401 lands after the first already refreshed.
                if (seen.length === 2) await firstGate;
                return new Response('', { status: 401 });
            }
            return Response.json({ response: live });
        });
        const tokenRefreshHandler = vi.fn(async () => {
            const tokens = { access_token: 'access-B', refresh_token: 'refresh-B' };
            setTimeout(releaseFirst401, 0);
            return tokens;
        });
        const client = new TeslaClient({ accessToken: 'access-A', refreshToken: 'refresh-A', tokenRefreshHandler });

        await Promise.all([client.getLiveStatus('site'), client.getLiveStatus('site')]);

        expect(tokenRefreshHandler).toHaveBeenCalledTimes(1);
        expect(tokenRefreshHandler).toHaveBeenCalledWith('refresh-A');
        expect(seen.filter(auth => auth === 'Bearer access-B')).toHaveLength(2);
    });

    it('refreshes with the grant the request was sent with, not one rotated meanwhile', async () => {
        const tokenRefreshHandler = vi.fn(async () => ({ access_token: 'access-B', refresh_token: 'refresh-B' }));
        let calls = 0;
        const client = new TeslaClient({
            accessToken: 'access-A', refreshToken: 'refresh-A', tokenRefreshHandler,
            // Another worker's rotation is adopted before the first request.
            beforeRequest: async () => (calls++ === 0 ? { access_token: 'access-A2', refresh_token: 'refresh-A2' } : undefined),
        });
        vi.spyOn(globalThis, 'fetch')
            .mockResolvedValueOnce(new Response('', { status: 401 }))
            .mockResolvedValueOnce(Response.json({ response: { percentage_charged: 1 } }));
        await client.getLiveStatus('site');
        expect(tokenRefreshHandler).toHaveBeenCalledWith('refresh-A2');
    });
});

describe('TeslaClient stored-credential adoption', () => {
    afterEach(() => vi.restoreAllMocks());

    it('never adopts a refresh grant into a client that cannot coordinate a refresh', async () => {
        const direct = vi.spyOn(TeslaClient, 'refreshAccessToken');
        const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 401 }));
        const client = new TeslaClient({
            accessToken: 'access-A',
            beforeRequest: async () => ({ access_token: 'access-B', refresh_token: 'account-refresh' }),
        });
        await expect(client.getLiveStatus('site')).rejects.toThrow();
        // The newer access token is still used; the account's grant is not.
        expect(fetchMock.mock.calls[0][1]?.headers).toMatchObject({ Authorization: 'Bearer access-B' });
        expect(direct).not.toHaveBeenCalled();
    });
});
