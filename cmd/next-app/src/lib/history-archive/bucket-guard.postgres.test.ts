import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { assertBucketMatchesDatabase } from './bucket-guard';

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;

describe.skipIf(!socket)('bucket guard on private local PostgreSQL', { timeout: 60000 }, () => {
    let admin: Pool;
    let plain: Pool;
    let marked: Pool;
    const suffix = randomUUID().replaceAll('-', '');
    const names = [`bucket_guard_plain_${suffix}`, `bucket_guard_dev_${suffix}`];
    const open = (database: string) => new Pool({ host: socket, port: 55439, database, user: process.env.USER, max: 2 });
    const dev = { bucket: 'pwusage-history-dev' };
    const prod = { bucket: 'pwusage-history-prod' };

    beforeAll(async () => {
        if (!socket || !/^\/(?:private\/)?tmp\/compact-energy-pg-[A-Za-z0-9-]+$/.test(socket)
            || (statSync(socket).mode & 0o777) !== 0o700) throw new Error('Unsafe integration socket');
        admin = new Pool({ host: socket, port: 55439, database: 'postgres', user: process.env.USER });
        for (const n of names) await admin.query(`CREATE DATABASE ${n}`);
        plain = open(names[0]);
        marked = open(names[1]);
        await marked.query(`CREATE SCHEMA pwusage_env; CREATE TABLE pwusage_env.environment (name text PRIMARY KEY);
            INSERT INTO pwusage_env.environment VALUES ('dev')`);
    });
    afterAll(async () => {
        await plain?.end();
        await marked?.end();
        if (admin) {
            try { for (const n of names) await admin.query(`DROP DATABASE IF EXISTS ${n}`); } finally { await admin.end(); }
        }
    });

    it('without the pwusage_env schema: prod bucket passes, dev bucket is refused', async () => {
        await expect(assertBucketMatchesDatabase(plain, prod, '', {})).resolves.toBeUndefined();
        await expect(assertBucketMatchesDatabase(plain, dev, '', {})).rejects.toThrow(/not marked dev/);
    });
    it('with the dev marker: dev bucket + dev/ prefix passes, prod bucket is refused', async () => {
        await expect(assertBucketMatchesDatabase(marked, dev, 'dev/', {})).resolves.toBeUndefined();
        await expect(assertBucketMatchesDatabase(marked, prod, 'dev/', {})).rejects.toThrow(/dev database/);
        await expect(assertBucketMatchesDatabase(marked, dev, '', {})).rejects.toThrow(/prefix/);
    });
});
