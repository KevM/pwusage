/**
 * Test a site's stored Tesla auth/refresh token by loading its profile.
 *
 *   npx tsx scripts/check-site-auth.ts --site <siteId> [--force-refresh] [--json]
 *
 * The profile load goes through the same coordinated refresh path as any app request
 * (a 401 rotates the stored grant via the lease and persists the rotation), so a success
 * means the stored credentials are usable and a failure names the state that stopped it.
 * The script is read-only apart from that profile request — and the token rotation it
 * can trigger, exactly as the app does.
 *
 * Without --force-refresh the probe sends the stored access token as is; a 401 triggers
 * the refresh path, so a valid access token reports success without exercising the grant.
 * --force-refresh sends a placeholder access token to force the 401 -> refresh -> retry
 * path on every run, testing the refresh grant itself (it rotates and persists the grant
 * when it succeeds, as any expired-access-token load would).
 *
 * Exit codes: 0 = profile loaded; 1 = profile load failed; 2 = site missing or no
 * refresh token stored (nothing to test).
 *
 * In --json mode, stdout carries only the report JSON; every diagnostic line
 * (TeslaClient and observability console output) is routed to stderr.
 */
import { loadEnvConfig } from '@next/env';
import path from 'path';
import { createHash } from 'node:crypto';

// Load env before importing app modules that depend on DATABASE_URL, tokens, etc.
loadEnvConfig(path.resolve(__dirname, '../'));

interface CliArgs {
    siteId: string;
    forceRefresh: boolean;
    json: boolean;
}

function parseArgs(argv: string[]): CliArgs {
    const args: CliArgs = { siteId: '', forceRefresh: false, json: false };
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i];
        if (token === '--site' || token === '--site-id') {
            const value = argv[++i];
            if (!value || value.startsWith('--')) throw new Error('--site requires a value');
            args.siteId = value;
        } else if (token === '--force-refresh') {
            args.forceRefresh = true;
        } else if (token === '--json') {
            args.json = true;
        } else {
            throw new Error(`Unknown argument: ${token}`);
        }
    }
    if (!args.siteId) throw new Error('Usage: --site <siteId> [--force-refresh] [--json]');
    return args;
}

function fingerprint(value: string): string {
    return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/** Route every diagnostic console line to stderr, keeping stdout for the report. */
function silenceDiagnostics(): void {
    const toStderr = (...args: unknown[]) => process.stderr.write(args.map(String).join(' ') + '\n');
    console.log = toStderr;
    console.error = toStderr;
    console.warn = toStderr;
}

function errorSummary(error: unknown): { name: string; code?: string; status?: number; message: string } {
    if (!(error instanceof Error)) return { name: typeof error, message: String(error) };
    const details = error as Error & { code?: unknown; status?: unknown };
    return {
        name: error.name,
        ...(typeof details.code === 'string' ? { code: details.code } : {}),
        ...(typeof details.status === 'number' ? { status: details.status } : {}),
        message: error.message.slice(0, 300),
    };
}

async function run(): Promise<void> {
    const args = parseArgs(process.argv.slice(2));
    if (args.json) silenceDiagnostics();
    const { SiteRepo } = await import('../src/lib/site-repo');
    const { UserRepo } = await import('../src/lib/user-repo');
    const { TeslaClient } = await import('../src/lib/tesla-client');
    const { TeslaTokenRepo } = await import('../src/lib/tesla-token-repo');

    const siteRepo = new SiteRepo();
    const site = await siteRepo.getSite(args.siteId);
    if (!site) {
        if (args.json) {
            process.stdout.write(JSON.stringify({ site: { id: args.siteId }, result: 'site-not-found' }, null, 2) + '\n');
        } else {
            console.error(`Site not found: ${args.siteId}`);
        }
        process.exit(2);
    }

    const tokens = await new UserRepo().getTokensForSite(args.siteId);
    const state = tokens ? {
        connectionUser: fingerprint(tokens.user_id),
        isActive: tokens.is_active ?? null,
        authStatus: tokens.auth_status ?? null,
        refreshState: tokens.tesla_refresh_state ?? null,
        refreshLockExpires: Number(tokens.refresh_lock_expires) ? new Date(Number(tokens.refresh_lock_expires)).toISOString() : null,
        hasRefreshToken: Boolean(tokens.refresh_token),
        hasAccessToken: Boolean(tokens.access_token),
        teslaEnergySiteId: tokens.tesla_energy_site_id ?? null,
        fleetApiBaseUrl: tokens.fleet_api_base_url ?? null,
    } : null;

    const report: Record<string, unknown> = {
        site: { id: args.siteId, timezone: site.timezone, installed: site.installed ? new Date(site.installed).toISOString() : null },
        storedState: state,
        forceRefresh: args.forceRefresh,
    };

    const printState = () => {
        console.log(`\nSite ${args.siteId}:`);
        console.log(`- timezone: ${site.timezone ?? 'unknown'}`);
        console.log(`- installed: ${site.installed ? new Date(site.installed).toISOString() : 'unknown'}`);
        if (state) {
            console.log(`- connection user: ${state.connectionUser}`);
            console.log(`- is_active: ${state.isActive}  auth_status: ${state.authStatus}  refresh_state: ${state.refreshState}`);
            console.log(`- has_refresh_token: ${state.hasRefreshToken}  has_access_token: ${state.hasAccessToken}`);
            console.log(`- tesla_energy_site_id: ${state.teslaEnergySiteId ?? 'unknown'}  fleet_api_base_url: ${state.fleetApiBaseUrl ?? 'unknown'}`);
        } else {
            console.log('- no connection (no tokens row for this site)');
        }
    };

    if (!tokens?.refresh_token) {
        report.result = 'no-refresh-token';
        if (args.json) {
            process.stdout.write(JSON.stringify(report, null, 2) + '\n');
        } else {
            printState();
            console.log('\nNo refresh token stored — nothing to test.');
            console.log('The site needs a reconnect (/login) before it can be backfilled.');
        }
        process.exit(2);
    }

    if (!args.json) printState();

    // Same wiring as the app's site clients: the coordinated refresh path (lease,
    // rotation, persistence). No connection repair or flag gate — the stored grant is
    // what this script tests, so it is sent as is.
    const handlers = new TeslaTokenRepo().getLockedUserRefreshHandler(tokens.user_id);
    const refresh = { outcome: 'none' as 'none' | 'success' | 'failed' };
    const refreshHandler = async (refreshToken: string) => {
        try {
            const result = await handlers.refreshHandler(refreshToken);
            refresh.outcome = 'success';
            return result;
        } catch (error) {
            refresh.outcome = 'failed';
            throw error;
        }
    };
    const client = new TeslaClient({
        accessToken: args.forceRefresh ? 'expired' : tokens.access_token || 'expired',
        refreshToken: tokens.refresh_token,
        tokenRefreshHandler: refreshHandler,
        onTokenError: handlers.errorHandler,
        baseUrl: tokens.fleet_api_base_url,
        rateLimit: 'surface',
    });

    const startedAt = Date.now();
    try {
        const profile = await client.getUserInfo();
        report.result = 'profile-loaded';
        report.refresh = refresh.outcome;
        report.profile = {
            email: profile.email ?? null,
            fullName: profile.full_name ?? null,
            profileImageUrl: profile.profile_image_url ?? null,
        };
        report.durationMs = Date.now() - startedAt;
        if (args.json) {
            process.stdout.write(JSON.stringify(report, null, 2) + '\n');
        } else {
            console.log(`\nSite ${args.siteId}: profile loaded (${report.durationMs}ms).`);
            console.log(`- email: ${profile.email ?? 'unknown'}`);
            if (profile.full_name) console.log(`- full name: ${profile.full_name}`);
            if (refresh.outcome === 'success') {
                console.log('- refresh grant exercised and rotated (as any expired-access-token load would).');
            } else if (refresh.outcome === 'failed') {
                // The refresh failed but the retry succeeded (a parallel worker may have
                // rotated the grant); say so rather than hide it.
                console.log('- refresh failed, yet the request succeeded (a parallel rotation may have landed).');
            } else {
                console.log('- stored access token served the request; the refresh grant was not exercised.');
                console.log('  Re-run with --force-refresh to force the 401 -> refresh -> retry path.');
            }
        }
        process.exit(0);
    } catch (error) {
        const summary = errorSummary(error);
        report.result = 'profile-failed';
        report.refresh = refresh.outcome;
        report.error = summary;
        report.durationMs = Date.now() - startedAt;
        if (args.json) {
            process.stdout.write(JSON.stringify(report, null, 2) + '\n');
        } else {
            console.log(`\nSite ${args.siteId}: profile load FAILED (${report.durationMs}ms).`);
            if (refresh.outcome === 'failed') console.log('- refresh grant failed (see error).');
            console.log(`- ${summary.name}${summary.status !== undefined ? ` (status ${summary.status})` : ''}${summary.code ? ` (${summary.code})` : ''}`);
            console.log(`- ${summary.message}`);
        }
        process.exit(1);
    }
}

run().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
