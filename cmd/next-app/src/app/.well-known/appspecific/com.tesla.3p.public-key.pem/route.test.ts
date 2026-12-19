import { createPublicKey } from 'node:crypto';
import { DEV_TESLA_PUBLIC_KEY } from '@/lib/tesla-public-keys/dev';
import { GRIDSQUIRREL_TESLA_PUBLIC_KEY } from '@/lib/tesla-public-keys/gridsquirrel';
import { PWUSAGE_TESLA_PUBLIC_KEY } from '@/lib/tesla-public-keys/pwusage';
import { describe, expect, it } from 'vitest';
import { GET } from './route';

const PWUSAGE_PEM = PWUSAGE_TESLA_PUBLIC_KEY;

function request(host?: string): Request {
    return new Request('http://localhost/.well-known/appspecific/com.tesla.3p.public-key.pem', {
        headers: host ? { host } : {},
    });
}

describe('GET /.well-known/appspecific/com.tesla.3p.public-key.pem', () => {
    it('pwusage host gets the pwusage key', async () => {
        const res = await GET(request('pwusage.fm.rodeo'));
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('application/x-pem-file');
        expect(res.headers.get('cache-control')).toBe('public, max-age=3600');
        // One URL, a different key per host: shared caches must key on Host.
        expect(res.headers.get('vary')).toBe('Host');
        expect(await res.text()).toBe(PWUSAGE_PEM);
    });

    it('host matching ignores case and port', async () => {
        const res = await GET(request('PWUSAGE.FM.RODEO:443'));
        expect(res.status).toBe(200);
        expect(await res.text()).toBe(PWUSAGE_PEM);
    });

    it('gridsquirrel host gets the gridsquirrel key', async () => {
        const res = await GET(request('gridsquirrel.app'));
        expect(res.status).toBe(200);
        expect(await res.text()).toBe(GRIDSQUIRREL_TESLA_PUBLIC_KEY);
    });

    it('serves a distinct P-256 key for beta', async () => {
        const res = await GET(request('BETA.gridsquirrel.app:443'));
        expect(res.status).toBe(200);
        expect(res.headers.get('vary')).toBe('Host');
        const pem = await res.text();
        expect(pem).toBe(DEV_TESLA_PUBLIC_KEY);
        expect(pem).not.toBe(GRIDSQUIRREL_TESLA_PUBLIC_KEY);
        expect(pem).not.toBe(PWUSAGE_PEM);
        expect(createPublicKey(pem).asymmetricKeyDetails?.namedCurve).toBe('prime256v1');
    });

    it('unknown host gets 404', async () => {
        expect((await GET(request('example.vercel.app'))).status).toBe(404);
        expect((await GET(request())).status).toBe(404);
    });
});
