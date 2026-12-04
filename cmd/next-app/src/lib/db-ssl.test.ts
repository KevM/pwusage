import { X509Certificate } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveDatabaseConnection, SUPABASE_ROOT_CA_2021 } from './db-ssl';

const POOLER = 'postgresql://postgres.ref:secret@aws-1-us-west-2.pooler.supabase.com:6543/postgres';
const OTHER_CA = '-----BEGIN CERTIFICATE-----\nMIIBother\n-----END CERTIFICATE-----\n';

describe('resolveDatabaseConnection', () => {
  it('verifies remote databases against the bundled Supabase root CA by default', () => {
    const { connectionString, ssl } = resolveDatabaseConnection(POOLER, {});

    expect(connectionString).toBe(POOLER);
    expect(ssl).toEqual({ rejectUnauthorized: true, ca: SUPABASE_ROOT_CA_2021 });
  });

  it('bundles the published Supabase Root 2021 CA', () => {
    const cert = new X509Certificate(SUPABASE_ROOT_CA_2021);

    expect(cert.subject).toContain('CN=Supabase Root 2021 CA');
    expect(cert.ca).toBe(true);
    // Fingerprint of https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt
    expect(cert.fingerprint256).toBe(
      '80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA',
    );
  });

  it.each(['require', 'no-verify', 'prefer', 'verify-full', 'disable'])(
    'drops sslmode=%s from remote URLs so it cannot override verification',
    (mode) => {
      const { connectionString, ssl } = resolveDatabaseConnection(`${POOLER}?sslmode=${mode}&application_name=pwusage`, {});

      expect(connectionString).toBe(`${POOLER}?application_name=pwusage`);
      expect(ssl).toMatchObject({ rejectUnauthorized: true });
    },
  );

  it('drops every libpq ssl parameter pg would otherwise apply over the ssl object', () => {
    const { connectionString } = resolveDatabaseConnection(
      `${POOLER}?ssl=true&sslrootcert=/x&sslcert=/y&sslkey=/z&sslmode=require&uselibpqcompat=true`,
      {},
    );

    expect(connectionString).toBe(POOLER);
  });

  it('prefers DATABASE_SSL_CA, expanding escaped newlines', () => {
    const { ssl } = resolveDatabaseConnection(POOLER, { DATABASE_SSL_CA: OTHER_CA.replace(/\n/g, '\\n') });

    expect(ssl).toEqual({ rejectUnauthorized: true, ca: OTHER_CA });
  });

  it('reads DATABASE_SSL_CA_FILE when set', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'db-ssl-')), 'ca.crt');
    writeFileSync(file, OTHER_CA);

    const { ssl } = resolveDatabaseConnection(POOLER, { DATABASE_SSL_CA_FILE: file });

    expect(ssl).toEqual({ rejectUnauthorized: true, ca: OTHER_CA });
  });

  it('fails loudly when DATABASE_SSL_CA_FILE cannot be read', () => {
    expect(() => resolveDatabaseConnection(POOLER, { DATABASE_SSL_CA_FILE: '/nonexistent/ca.crt' })).toThrow(
      'Failed to read database SSL CA file',
    );
  });

  it.each([
    'postgresql://u:p@/postgres?host=aws-1-us-west-2.pooler.supabase.com&sslmode=require',
    'postgresql://u:p@localhost/postgres?host=remote.example.com',
    'postgresql://u:p@localhost/postgres?host=REMOTE.example.com&sslmode=no-verify',
  ])('verifies remote hosts named by a host query parameter (%s)', (url) => {
    const { connectionString, ssl } = resolveDatabaseConnection(url, {});

    expect(connectionString).not.toContain('sslmode');
    expect(ssl).toEqual({ rejectUnauthorized: true, ca: SUPABASE_ROOT_CA_2021 });
  });

  it.each([
    'postgresql://user@localhost:5432/test?host=%2Fvar%2Frun%2Fpostgresql',
    'postgresql://user@remote.example.com/test?host=localhost',
    'postgresql://user@remote.example.com/test?host=::1',
  ])('treats a local host query parameter as authoritative (%s)', (url) => {
    expect(resolveDatabaseConnection(url, {}).ssl).toBeUndefined();
  });

  it.each([
    'postgresql://user@localhost:5432/test',
    'postgresql://user@127.0.0.1:5432/test?sslmode=disable',
    'postgresql://user@[::1]:5432/test',
    'postgresql://egress@localhost:55447/postgres?sslmode=disable&host=%2Ftmp%2Fsock',
  ])('leaves local connections (%s) to the URL’s own settings', (url) => {
    const { connectionString, ssl } = resolveDatabaseConnection(url, {});

    expect(connectionString).toBe(url);
    expect(ssl).toBeUndefined();
  });
});
