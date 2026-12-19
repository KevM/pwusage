/**
 * Registers this Tesla application on a Fleet API region, once per region.
 *
 *   npx tsx scripts/register-tesla-partner.ts --region eu --domain <app domain> [--app tesla:pwusage|tesla:gridsquirrel] [--check]
 *
 * A host where the app was never registered answers 412 ("Unregistered account") to every
 * account in that region, for example `site.member.reconcile-failed` with errorStatus 412 for an
 * account on the EU host. --check only looks the domain up; without it the script registers the
 * domain when the lookup says it isn't, then looks it up again. Tesla reads the app's public key
 * from https://<domain>/.well-known/appspecific/com.tesla.3p.public-key.pem, and the domain must
 * match the root domain of the app's allowed origins on developer.tesla.com.
 *
 * The lookup answers 403 "Unauthorized missing scopes" for this app's partner token (Dec 2026, with
 * every scope it can request), so it can't confirm a registration: the script then registers anyway
 * (re-registering the same domain is allowed) and succeeds on a 2xx register response. Confirm in
 * Axiom that the region's 412s stop.
 *
 * --app picks the Tesla app (default tesla:pwusage); its credentials come from the app registry
 * (src/lib/tesla-apps.ts). Only VERCEL_ENV=production selects production credentials.
 * See Authentication.md "Two Tesla apps" for variable names. Register each app on its
 * own domain. Prints statuses only, never tokens.
 */
import './bootstrap-env';
import { parseArgs } from 'node:util';
import { parseTeslaAppId, teslaAppCredentials } from '../src/lib/tesla-apps';
import { checkPartnerRegistration, fetchPartnerToken, registerPartner, type PartnerRegistrationCheck } from '../src/lib/tesla-partner-registration';
import { DEFAULT_FLEET_BASE_URL, EU_FLEET_BASE_URL } from '../src/lib/tesla-region';

const REGIONS: Record<string, string> = { na: DEFAULT_FLEET_BASE_URL, eu: EU_FLEET_BASE_URL };

function describe(check: PartnerRegistrationCheck): string {
    if (check.registered) return `${check.status}, registered`;
    return check.status === 403 ? '403, unavailable to this token (missing scopes)' : `${check.status}, not registered`;
}

async function main(): Promise<number> {
    const { values } = parseArgs({ options: { region: { type: 'string' }, domain: { type: 'string' }, check: { type: 'boolean', default: false }, app: { type: 'string', default: 'tesla:pwusage' } } });
    const baseUrl = REGIONS[values.region ?? ''];
    const app = parseTeslaAppId(values.app);
    if (!baseUrl || !values.domain || !app) {
        console.error('Usage: --region na|eu --domain <app domain> [--app tesla:pwusage|tesla:gridsquirrel] [--check]');
        return 2;
    }
    const { clientId, clientSecret } = teslaAppCredentials(app);
    const token = await fetchPartnerToken({ clientId, clientSecret, baseUrl });
    const at = { baseUrl, token, domain: values.domain };
    const before = await checkPartnerRegistration(at);
    console.log(`${values.region}: lookup ${describe(before)}`);
    if (before.registered || values.check) return before.registered ? 0 : 1;

    const { status } = await registerPartner(at);
    console.log(`${values.region}: register ${status}`);
    return status >= 200 && status < 300 ? 0 : 1;
}

main().then(code => process.exit(code), error => {
    console.error(error instanceof Error ? error.message : 'Registration failed');
    process.exit(1);
});
