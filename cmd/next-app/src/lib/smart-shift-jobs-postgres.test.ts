import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { createActivityTestDatabase, safeActivityTestSocket as safeSocket } from './battery-hold-activity-test-db';
import { SmartShiftJobsRepo } from './smart-shift-jobs-repo';

describe.skipIf(!safeSocket)('SiteLoadProfile (isolated PostgreSQL)', () => {
    let pool: Pool;
    let repo: SmartShiftJobsRepo;

    beforeAll(async () => {
        pool = await createActivityTestDatabase('smart_shift_jobs');
        await pool.query(`
            INSERT INTO "User" (id) VALUES ('u1') ON CONFLICT (id) DO NOTHING;
            INSERT INTO "Site" (id, user_id) VALUES ('s1', 'u1') ON CONFLICT (id) DO NOTHING;
        `);

        const migration = (await readdir('db-migrations')).find(file =>
            file.endsWith('_add_site_load_profile.sql'),
        );
        if (!migration) throw new Error('add_site_load_profile migration missing');
        const sql = await readFile(`db-migrations/${migration}`, 'utf8');
        await pool.query(sql);
        await pool.query(sql); // idempotent

        repo = new SmartShiftJobsRepo(pool);
    });

    afterAll(async () => {
        await pool?.end();
    });

    beforeEach(async () => {
        await pool.query('TRUNCATE "SiteLoadProfile"');
        await pool.query(`
            INSERT INTO "Site" (id, user_id, load_profiles_seeded_at)
            VALUES ('s1', 'u1', NULL)
            ON CONFLICT (id) DO UPDATE SET load_profiles_seeded_at = NULL
        `);
    });

    it('enforces RLS and role privileges on SiteLoadProfile', async () => {
        const rlsRes = await pool.query<{ rowsecurity: boolean }>(
            `SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = 'SiteLoadProfile'`,
        );
        expect(rlsRes.rows[0]?.rowsecurity).toBe(true);

        const privRes = await pool.query<{ grantee: string; privilege_type: string }>(
            `SELECT grantee, privilege_type
             FROM information_schema.role_table_grants
             WHERE table_schema = 'public' AND table_name = 'SiteLoadProfile'`,
        );
        const grantees = new Set(privRes.rows.map(r => r.grantee));
        expect(grantees.has('service_role')).toBe(true);
        expect(grantees.has('anon')).toBe(false);
        expect(grantees.has('authenticated')).toBe(false);
    });

    it('seeds 6 starter jobs once and never re-seeds after deleting all jobs', async () => {
        const first = await repo.listOrSeed('s1');
        expect(first).toHaveLength(6);
        expect(first.map(j => j.id)).toEqual([
            'car',
            'dishwasher',
            'washer',
            'dryer',
            'washer-dryer-combo',
            'custom-example',
        ]);
        expect(first[0].isSelected).toBe(true);
        expect(first[0].isLastEv).toBe(true);

        for (const job of first) {
            await repo.delete('s1', job.id);
        }

        const afterDelete = await repo.listOrSeed('s1');
        expect(afterDelete).toEqual([]);
    });

    it('enforces unique partial indexes and CHECK constraints', async () => {
        await repo.listOrSeed('s1');

        // Duplicate is_selected fails unique partial index
        await expect(
            pool.query(
                `INSERT INTO "SiteLoadProfile" (id, site_id, name, kind, energy_kwh, duration_hours, is_selected)
                 VALUES ('extra', 's1', 'Extra', 'custom', 2, 1, true)`,
            ),
        ).rejects.toThrow();

        // Duplicate is_last_ev fails unique partial index
        await expect(
            pool.query(
                `INSERT INTO "SiteLoadProfile" (id, site_id, name, kind, energy_kwh, duration_hours, car_settings, is_last_ev)
                 VALUES ('extra-car', 's1', 'Extra EV', 'car', 10, 2, '{"capacityKwh":60,"initialStateOfCharge":20,"targetStateOfCharge":80,"chargingLevel":"level2"}'::jsonb, true)`,
            ),
        ).rejects.toThrow();

        // car without car_settings fails CHECK
        await expect(
            pool.query(
                `INSERT INTO "SiteLoadProfile" (id, site_id, name, kind, energy_kwh, duration_hours, car_settings)
                 VALUES ('bad-car', 's1', 'Bad EV', 'car', 10, 2, NULL)`,
            ),
        ).rejects.toThrow();

        // size on non-custom fails CHECK
        await expect(
            pool.query(
                `INSERT INTO "SiteLoadProfile" (id, site_id, name, kind, energy_kwh, duration_hours, size)
                 VALUES ('bad-size', 's1', 'Bad Size', 'appliance', 5, 2, 'small')`,
            ),
        ).rejects.toThrow();

        // non-positive energy_kwh fails CHECK
        await expect(
            pool.query(
                `INSERT INTO "SiteLoadProfile" (id, site_id, name, kind, energy_kwh, duration_hours)
                 VALUES ('bad-kwh', 's1', 'Bad kWh', 'custom', 0, 2)`,
            ),
        ).rejects.toThrow();
    });

    it('cascades deletes when Site is deleted and updates selected/lastEv on delete', async () => {
        await repo.listOrSeed('s1');
        const remaining = await repo.delete('s1', 'car');
        expect(remaining).toHaveLength(5);
        expect(remaining[0].id).toBe('dishwasher');
        expect(remaining[0].isSelected).toBe(true);

        await pool.query(`DELETE FROM "Site" WHERE id = 's1'`);
        const countRes = await pool.query<{ count: string }>(
            `SELECT COUNT(*)::text AS count FROM "SiteLoadProfile" WHERE site_id = 's1'`,
        );
        expect(countRes.rows[0].count).toBe('0');
    });
});
