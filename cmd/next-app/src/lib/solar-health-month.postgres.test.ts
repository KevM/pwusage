import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';

const h = vi.hoisted(() => ({ pool: null as unknown as import('pg').Pool }));
vi.mock('./db', () => ({
    pool: new Proxy({}, {
        get: (_target, key: string) => {
            const value = (h.pool as unknown as Record<string, unknown>)[key];
            return typeof value === 'function' ? value.bind(h.pool) : value;
        },
    }),
}));

import { hasSolarHealthMonth, recordSolarHealthMonths } from './solar-analysis-repo';

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const migrationDir = new URL('../../db-migrations/', import.meta.url);

describe.skipIf(!socket)('Solar Health months on private local PostgreSQL', { timeout: 60000 }, () => {
    let pool: Pool;
    let admin: Pool;
    const database = `solar_health_month_test_${randomUUID().replaceAll('-', '')}`;
    const rows = async () => (await pool.query(
        `SELECT to_char(month, 'YYYY-MM') AS month, factor, clear_days, score_vs_new, aging_percent_per_year
         FROM "SolarHealthMonth" WHERE site_id = 'site' ORDER BY month`)).rows;

    beforeAll(async () => {
        if (!socket || !/^\/(?:private\/)?tmp\/compact-energy-pg-[A-Za-z0-9-]+$/.test(socket)
            || (statSync(socket).mode & 0o777) !== 0o700) throw new Error('Unsafe integration socket');
        admin = new Pool({ host: socket, port: 55439, database: 'postgres', user: process.env.USER });
        await admin.query(`CREATE DATABASE ${database}`);
        pool = new Pool({ host: socket, port: 55439, database, user: process.env.USER, max: 2 });
        h.pool = pool;
        await pool.query(`DO $$ BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
            END $$;
            CREATE TABLE "Site" (id text PRIMARY KEY); INSERT INTO "Site" VALUES ('site');`);
        const file = readdirSync(migrationDir).find(n => n.endsWith('_solar_health_month.sql'));
        if (!file) throw new Error('Missing migration');
        const sql = readFileSync(new URL(file, migrationDir), 'utf8');
        await pool.query(sql);
        await pool.query(sql); // idempotent
    });
    afterAll(async () => {
        await pool?.end();
        if (admin) { try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); } }
    });

    it('fills every month on the first write and keeps each month\'s checkpoint score afterwards', async () => {
        await recordSolarHealthMonths('site', [
            { year: 2026, month: 9, factor: 0.98, clearDays: 12 },
            { year: 2026, month: 10, factor: 0.97, clearDays: 9 },
        ], { year: 2026, month: 10, scoreVsNew: 0.95, agingPercentPerYear: 0.4 });
        expect(await rows()).toEqual([
            { month: '2026-09', factor: 0.98, clear_days: 12, score_vs_new: null, aging_percent_per_year: null },
            { month: '2026-10', factor: 0.97, clear_days: 9, score_vs_new: 0.95, aging_percent_per_year: 0.4 },
        ]);

        // November completes: October's factor is revised, its checkpoint score stays.
        await recordSolarHealthMonths('site', [
            { year: 2026, month: 9, factor: 0.98, clearDays: 12 },
            { year: 2026, month: 10, factor: 0.96, clearDays: 10 },
            { year: 2026, month: 11, factor: 0.95, clearDays: 7 },
        ], { year: 2026, month: 11, scoreVsNew: 0.94, agingPercentPerYear: null });
        expect(await rows()).toEqual([
            { month: '2026-09', factor: 0.98, clear_days: 12, score_vs_new: null, aging_percent_per_year: null },
            { month: '2026-10', factor: 0.96, clear_days: 10, score_vs_new: 0.95, aging_percent_per_year: 0.4 },
            { month: '2026-11', factor: 0.95, clear_days: 7, score_vs_new: 0.94, aging_percent_per_year: null },
        ]);
    });

    it('finds a recorded month', async () => {
        expect(await hasSolarHealthMonth('site', 2026, 11)).toBe(true);
        expect(await hasSolarHealthMonth('site', 2026, 12)).toBe(false);
        expect(await hasSolarHealthMonth('other', 2026, 11)).toBe(false);
    });

    it('goes with the site', async () => {
        await pool.query(`DELETE FROM "Site" WHERE id = 'site'`);
        expect(await rows()).toEqual([]);
    });
});
