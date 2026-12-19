import type { TeslaAppId } from './tesla-apps';
import { DEV_TESLA_PUBLIC_KEY } from './tesla-public-keys/dev';
import { GRIDSQUIRREL_TESLA_PUBLIC_KEY } from './tesla-public-keys/gridsquirrel';
import { PWUSAGE_TESLA_PUBLIC_KEY } from './tesla-public-keys/pwusage';

// The Dev registration has its own key without adding a production OAuth connection type.
type TeslaKeyId = TeslaAppId | 'tesla:dev';

// Tesla reads each app's public key from the app's own domain, so the key served
// depends on the request host.
const APP_BY_HOST: Record<string, TeslaKeyId> = {
    'beta.gridsquirrel.app': 'tesla:dev',
    'pwusage.fm.rodeo': 'tesla:pwusage',
    'gridsquirrel.app': 'tesla:gridsquirrel',
};

/** The Tesla app whose domain is `host` (case and port ignored), if any. */
export function teslaAppForHost(host: string | null): TeslaKeyId | undefined {
    if (!host) return undefined;
    const name = host.trim().toLowerCase().replace(/:\d+$/, '');
    return Object.hasOwn(APP_BY_HOST, name) ? APP_BY_HOST[name] : undefined;
}

/** The committed public key for `app`, or undefined when none has been committed yet. */
export function teslaPublicKeyPem(app: TeslaKeyId): string | undefined {
    switch (app) {
        case 'tesla:dev':
            return DEV_TESLA_PUBLIC_KEY;
        case 'tesla:pwusage':
            return PWUSAGE_TESLA_PUBLIC_KEY;
        case 'tesla:gridsquirrel':
            return GRIDSQUIRREL_TESLA_PUBLIC_KEY;
    }
}
