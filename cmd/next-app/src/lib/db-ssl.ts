import fs from 'node:fs';
import path from 'node:path';
import type { ConnectionOptions } from 'node:tls';

/**
 * Supabase Root 2021 CA, which signs both the Supavisor pooler and direct database certificates.
 * Published at https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt
 * (SHA-256 80:70:25:AD:…:E6:CA:FA, valid until 2031-04-26). Override with DATABASE_SSL_CA or
 * DATABASE_SSL_CA_FILE if Supabase rotates it or the database is hosted elsewhere.
 */
export const SUPABASE_ROOT_CA_2021 = `-----BEGIN CERTIFICATE-----
MIIDxDCCAqygAwIBAgIUbLxMod62P2ktCiAkxnKJwtE9VPYwDQYJKoZIhvcNAQEL
BQAwazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5l
dyBDYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJh
c2UgUm9vdCAyMDIxIENBMB4XDTIxMDQyODEwNTY1M1oXDTMxMDQyNjEwNTY1M1ow
azELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5ldyBD
YXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJhc2Ug
Um9vdCAyMDIxIENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqQXW
QyHOB+qR2GJobCq/CBmQ40G0oDmCC3mzVnn8sv4XNeWtE5XcEL0uVih7Jo4Dkx1Q
DmGHBH1zDfgs2qXiLb6xpw/CKQPypZW1JssOTMIfQppNQ87K75Ya0p25Y3ePS2t2
GtvHxNjUV6kjOZjEn2yWEcBdpOVCUYBVFBNMB4YBHkNRDa/+S4uywAoaTWnCJLUi
cvTlHmMw6xSQQn1UfRQHk50DMCEJ7Cy1RxrZJrkXXRP3LqQL2ijJ6F4yMfh+Gyb4
O4XajoVj/+R4GwywKYrrS8PrSNtwxr5StlQO8zIQUSMiq26wM8mgELFlS/32Uclt
NaQ1xBRizkzpZct9DwIDAQABo2AwXjALBgNVHQ8EBAMCAQYwHQYDVR0OBBYEFKjX
uXY32CztkhImng4yJNUtaUYsMB8GA1UdIwQYMBaAFKjXuXY32CztkhImng4yJNUt
aUYsMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAB8spzNn+4VU
tVxbdMaX+39Z50sc7uATmus16jmmHjhIHz+l/9GlJ5KqAMOx26mPZgfzG7oneL2b
VW+WgYUkTT3XEPFWnTp2RJwQao8/tYPXWEJDc0WVQHrpmnWOFKU/d3MqBgBm5y+6
jB81TU/RG2rVerPDWP+1MMcNNy0491CTL5XQZ7JfDJJ9CCmXSdtTl4uUQnSuv/Qx
Cea13BX2ZgJc7Au30vihLhub52De4P/4gonKsNHYdbWjg7OWKwNv/zitGDVDB9Y2
CMTyZKG3XEu5Ghl1LEnI3QmEKsqaCLv12BnVjbkSeZsMnevJPs1Ye6TjjJwdik5P
o/bKiIz+Fq8=
-----END CERTIFICATE-----
`;

type DatabaseSslEnv = Readonly<Record<string, string | undefined>>;

export interface DatabaseConnection {
  connectionString: string;
  /** undefined leaves TLS to the URL (local databases only). */
  ssl: (ConnectionOptions & { rejectUnauthorized: true; ca: string }) | undefined;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

// pg applies these URL parameters over the `ssl` object (sslmode=require even turns
// verification off), so remote URLs must not carry any of them.
function isSslParam(name: string): boolean {
  return name.startsWith('ssl') || name === 'uselibpqcompat';
}

function isLocal(connectionString: string): boolean {
  try {
    const url = new URL(connectionString);
    // pg lets a `host` query parameter override the URL's hostname. It may be a Unix
    // socket path (local) or any remote host, so it decides when present.
    const hostParam = url.searchParams.get('host');
    if (hostParam !== null) {
      const host = hostParam.toLowerCase();
      return host.startsWith('/') || LOCAL_HOSTS.has(host) || host === '::1';
    }
    return LOCAL_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function stripSslParams(connectionString: string): string {
  const queryStart = connectionString.indexOf('?');
  if (queryStart === -1) return connectionString;
  const kept = connectionString
    .slice(queryStart + 1)
    .split('&')
    .filter((pair) => pair && !isSslParam(decodeURIComponent(pair.split('=')[0]).toLowerCase()));
  const base = connectionString.slice(0, queryStart);
  return kept.length ? `${base}?${kept.join('&')}` : base;
}

function resolveCa(env: DatabaseSslEnv): string {
  if (env.DATABASE_SSL_CA?.trim()) return env.DATABASE_SSL_CA.replace(/\\n/g, '\n');
  if (env.DATABASE_SSL_CA_FILE?.trim()) {
    const file = path.resolve(/*turbopackIgnore: true*/ env.DATABASE_SSL_CA_FILE);
    try {
      return fs.readFileSync(/*turbopackIgnore: true*/ file, 'utf8');
    } catch (err) {
      throw new Error(`[DB] Failed to read database SSL CA file at ${file}: ${err}`, { cause: err });
    }
  }
  return SUPABASE_ROOT_CA_2021;
}

/**
 * TLS settings for a pg Pool. Remote databases are always verified (chain and hostname)
 * against a pinned CA; there is no unverified fallback.
 */
export function resolveDatabaseConnection(connectionString: string, env: DatabaseSslEnv = process.env): DatabaseConnection {
  if (isLocal(connectionString)) return { connectionString, ssl: undefined };
  return {
    connectionString: stripSslParams(connectionString),
    ssl: { rejectUnauthorized: true, ca: resolveCa(env) },
  };
}
