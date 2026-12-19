import { requireEnv } from './env';

/**
 * The Tesla developer apps the server can hold connections from. Each app has
 * its own client id and secret; a user's Tesla connection belongs to one of them.
 */
export type TeslaAppId = 'tesla:pwusage' | 'tesla:gridsquirrel';

/** Connections created before multi-app support belong to the original app. */
export const LEGACY_TESLA_APP: TeslaAppId = 'tesla:pwusage';

interface TeslaAppEnv {
    clientIdEnv: string;
    secretEnv: string;
}

const PRODUCTION_APPS: Record<TeslaAppId, TeslaAppEnv> = {
    'tesla:pwusage': {
        clientIdEnv: 'PUBLIC_TESLA_OAUTH_CLIENT_ID',
        secretEnv: 'TESLA_OAUTH_SECRET',
    },
    'tesla:gridsquirrel': {
        clientIdEnv: 'TESLA_GRIDSQUIRREL_CLIENT_ID',
        secretEnv: 'TESLA_GRIDSQUIRREL_SECRET',
    },
};

const DEV_APPS: Record<TeslaAppId, TeslaAppEnv> = {
    'tesla:pwusage': {
        clientIdEnv: 'DEV_TESLA_CLIENT_ID',
        secretEnv: 'DEV_TESLA_CLIENT_SECRET',
    },
    'tesla:gridsquirrel': {
        clientIdEnv: 'DEV_TESLA_GRIDSQUIRREL_CLIENT_ID',
        secretEnv: 'DEV_TESLA_GRIDSQUIRREL_SECRET',
    },
};

// Preview and local builds can also run with NODE_ENV=production. Select
// the entire pair before looking up either value, with no cross-env fallback.
function credentialEnv(app: TeslaAppId): TeslaAppEnv {
    return process.env.VERCEL_ENV === 'production' ? PRODUCTION_APPS[app] : DEV_APPS[app];
}

const TESLA_APP_IDS = Object.keys(PRODUCTION_APPS) as TeslaAppId[];

export function parseTeslaAppId(value: unknown): TeslaAppId | undefined {
    return TESLA_APP_IDS.find((id) => id === value);
}

/** Client id and secret for an app. Throws, naming the missing variable, when either is unset. */
export function teslaAppCredentials(app: TeslaAppId): { clientId: string; clientSecret: string } {
    const env = credentialEnv(app);
    return {
        clientId: requireEnv(env.clientIdEnv),
        clientSecret: requireEnv(env.secretEnv),
    };
}

/** Trimmed client id, or undefined when unset. Never throws, for audience checks and pre-flight guards. */
export function teslaAppClientId(app: TeslaAppId): string | undefined {
    return process.env[credentialEnv(app).clientIdEnv]?.trim() || undefined;
}

/** Trimmed client secret, or undefined when unset. Never throws, for pre-flight guards. */
export function teslaAppSecret(app: TeslaAppId): string | undefined {
    return process.env[credentialEnv(app).secretEnv]?.trim() || undefined;
}

/** The app new Tesla consents are made against: `TESLA_CONSENT_APP`, defaulting to the legacy app. */
export function consentTeslaApp(): TeslaAppId {
    const raw = process.env.TESLA_CONSENT_APP?.trim();
    if (!raw) {
        return LEGACY_TESLA_APP;
    }
    const app = parseTeslaAppId(raw);
    if (!app) {
        throw new Error(`Unknown TESLA_CONSENT_APP: ${raw}`);
    }
    return app;
}
