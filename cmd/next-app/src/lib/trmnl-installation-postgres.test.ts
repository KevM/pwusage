import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { createActivityTestDatabase, safeActivityTestSocket } from './battery-hold-activity-test-db';
import { TrmnlInstallationRepo } from './trmnl-installation-repo';

const query = vi.hoisted(() => vi.fn());
vi.mock('./db', async importOriginal => ({
    ...await importOriginal<typeof import('./db')>(),
    pool: { query },
}));

describe.skipIf(!safeActivityTestSocket)('loose TRMNL claims (PostgreSQL)', () => {
    let pool: Pool;
    const repo = new TrmnlInstallationRepo();
    const maxAgeMs = 15 * 60 * 1000;

    beforeAll(async () => {
        pool = await createActivityTestDatabase('trmnl_installation_claims');
        query.mockImplementation(pool.query.bind(pool));
        await pool.query(`
            CREATE TABLE "TrmnlInstallation" (
                id integer PRIMARY KEY,
                uuid text UNIQUE,
                site_id text NOT NULL,
                plugin_setting_id integer,
                access_token text,
                created_at timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
                json jsonb
            )
        `);
    });

    afterAll(async () => { await pool?.end(); });

    beforeEach(async () => {
        await pool.query('TRUNCATE "TrmnlInstallation"');
    });

    it('keeps concurrent installations bound to their own credentials', async () => {
        await pool.query(`
            INSERT INTO "TrmnlInstallation" (id, site_id, access_token)
            VALUES (1, 'home-a', 'first'), (2, 'home-b', 'second')
        `);
        const claim = (id: number, uuid: string, accessToken: string) =>
            repo.claimPendingById(id, uuid, id + 100, {}, { accessToken, maxAgeMs });

        expect(await claim(1, 'device-b', 'second')).toBe(false);
        expect(await Promise.all([claim(1, 'device-a', 'first'), claim(2, 'device-b', 'second')]))
            .toEqual([true, true]);
        expect((await pool.query('SELECT uuid, site_id FROM "TrmnlInstallation" ORDER BY id')).rows)
            .toEqual([{ uuid: 'device-a', site_id: 'home-a' }, { uuid: 'device-b', site_id: 'home-b' }]);
    });

    it('refuses a duplicate appearing after lookup and refuses an expired claim', async () => {
        await pool.query(`
            INSERT INTO "TrmnlInstallation" (id, site_id, access_token, created_at)
            VALUES (1, 'home-a', 'shared', NOW()), (2, 'home-b', 'shared', NOW()),
                   (3, 'home-a', 'expired', NOW() - interval '16 minutes')
        `);
        expect(await repo.claimPendingById(1, 'device-a', 101, {}, { accessToken: 'shared', maxAgeMs })).toBe(false);
        expect(await repo.claimPendingById(3, 'device-a', 101, {}, { accessToken: 'expired', maxAgeMs })).toBe(false);
        expect((await pool.query('SELECT id FROM "TrmnlInstallation" WHERE uuid IS NOT NULL')).rows).toEqual([]);
    });
});
