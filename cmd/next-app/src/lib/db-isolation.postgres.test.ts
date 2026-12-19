import { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { getDb, pool } from './db';
import { withIoDeadline } from './io-deadline';

const socket = process.env.SITE_MEMBERSHIP_TEST_SOCKET;
if (socket && !/^\/(?:private\/)?tmp\/site-membership-pg-[a-zA-Z0-9]+$/.test(socket)) {
  throw new Error('Database isolation tests require a disposable local socket');
}

it.skipIf(!socket)('blocks writes on both preview pools until the Dev marker exists', async () => {
  const admin = new Pool({ host: socket, port: 55453, database: 'postgres', user: process.env.USER });
  vi.stubEnv('DATABASE_URL', `postgresql://localhost:55453/postgres?host=${encodeURIComponent(socket!)}`);
  vi.stubEnv('VERCEL_ENV', 'preview');
  const write = () => pool.query('INSERT INTO isolation_probe DEFAULT VALUES');
  try {
    await admin.query('CREATE TABLE isolation_probe (id serial)');
    await expect(write()).rejects.toThrow('Dev marker');
    await admin.query('CREATE SCHEMA pwusage_env; CREATE TABLE pwusage_env.environment (name text)');
    await expect(withIoDeadline(3000, write)).rejects.toThrow('Dev marker');
    expect((await admin.query('SELECT * FROM isolation_probe')).rowCount).toBe(0);
    await admin.query("INSERT INTO pwusage_env.environment VALUES ('dev')");
    await write();
    await withIoDeadline(3000, write);
    expect((await admin.query('SELECT * FROM isolation_probe')).rowCount).toBe(2);
  } finally {
    await admin.end();
    await getDb().end();
    await withIoDeadline(3000, () => getDb().end());
    vi.unstubAllEnvs();
  }
});
