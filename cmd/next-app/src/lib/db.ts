import { ioSignal, checkIoDeadline, abortable } from './io-deadline';
import { Pool, PoolConfig, type ClientBase, type PoolClient } from 'pg';
import { resolveDatabaseConnection } from './db-ssl';

// Force int8 to be parsed as number (if fits) or string? 
// By default pg parses bigint as string. We can leave it or force it.
// Date parsing: pg returns Date objects for timestamptz/timestamp.

const globalForDb = global as unknown as { pool: Pool };

// pg awaits this hook before lending a new connection to either application
// pool. A failed check discards the client before any caller SQL can run.
async function requireDevDatabase(client: ClientBase): Promise<void> {
  try {
    const result = await client.query("SELECT 1 FROM pwusage_env.environment WHERE name = 'dev' LIMIT 1");
    if (result.rowCount === 1) return;
  } catch {
    // Missing schema, insufficient privileges and timeouts all fail closed.
  }
  throw new Error('[DB] Cannot verify the Dev marker. Refusing this non-production connection.');
}

function createPool(bounded = false) {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error('[DB] DATABASE_URL is required to initialize the database pool.');
  }

  // Remote databases are always verified against a pinned CA (see db-ssl.ts).
  const { connectionString: connStr, ssl: sslConfig } = resolveDatabaseConnection(databaseUrl);

  const production = process.env.VERCEL_ENV === 'production' && process.env.NODE_ENV === 'production';
  const checkMarker = !production && (sslConfig !== undefined || process.env.VERCEL_ENV === 'preview');
  const poolConfig: PoolConfig = {
    onConnect: checkMarker ? requireDevDatabase : undefined,
    connectionString: connStr,
    ssl: sslConfig,
    // We connect through Supabase's Supavisor transaction pooler (port 6543),
    // whose max_client_connections cap (default 200) counts every client
    // connection this pool holds open. Keep max small so many concurrent warm
    // serverless instances (instances * max) stay well under that cap; the
    // pooler multiplexes these onto its own Postgres-side pool.
    max: bounded ? 3 : 5,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: bounded ? 1000 : 10000,
    ...(bounded ? { statement_timeout: 1500, lock_timeout: 1000, query_timeout: 2000 } : {}),
  };

  const dbPool = new Pool(poolConfig);

  // Add error handler to prevent crashing on idle client errors
  dbPool.on('error', (err) => {
    console.error('Unexpected error on idle client', err);
    // Don't process.exit() here; just log it. 
    // The pool will discard the client and create a new one when needed.
  });

  // Increase max listeners for parallel query operations
  dbPool.setMaxListeners(30); // Increased a bit more for safety

  // Cache the pool in every environment. In dev this survives HMR; in
  // production it makes the Proxy's per-access getPool() reuse one pool per
  // warm instance instead of constructing (and leaking) a new Pool on every
  // query, which was exhausting Postgres connections (EMAXCONN, limit 200).
  if (!bounded) globalForDb.pool = dbPool;

  return dbPool;
}

let boundedPool: Pool | undefined;
function getPool() {
  if (ioSignal()) return boundedPool ??= createPool(true);
  if (globalForDb.pool) {
    return globalForDb.pool;
  }

  return createPool();
}

async function connectWithinDeadline(dbPool: Pool, signal: AbortSignal): Promise<PoolClient> {
  signal.throwIfAborted();
  const acquiring = dbPool.connect().then(client => {
    if (signal.aborted) { client.release(true); signal.throwIfAborted(); }
    return client;
  });
  return abortable(acquiring, signal);
}

const pool = new Proxy({} as Pool, {
  get(_target, prop) {
    checkIoDeadline();
    const dbPool = getPool();
    if (prop === 'connect' && ioSignal()) {
      return async () => {
        checkIoDeadline();
        const signal = ioSignal()!;
        const client = await connectWithinDeadline(dbPool, signal);
        return new Proxy(client, {
          get(target, key) {
            if (key === 'query') return (...args: unknown[]) => {
              signal.throwIfAborted();
              return abortable(Reflect.apply(target.query, target, args) as Promise<unknown>, signal);
            };
            if (key === 'release') return (destroy?: boolean) => target.release(destroy || signal.aborted);
            const value = Reflect.get(target, key, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }) as PoolClient;
      };
    }
    if (prop === 'query' && ioSignal()) {
      return async (...args: unknown[]) => {
        const signal = ioSignal()!;
        const client = await connectWithinDeadline(dbPool, signal);
        try {
          signal.throwIfAborted();
          return await abortable(Reflect.apply(client.query, client, args) as Promise<unknown>, signal);
        } finally { client.release(signal.aborted); }
      };
    }
    const value = Reflect.get(dbPool, prop, dbPool);
    return typeof value === 'function' ? value.bind(dbPool) : value;
  },
  set(_target, prop, value) {
    return Reflect.set(getPool(), prop, value);
  },
}) as Pool;

export { pool };

export function getDb() {
  return getPool();
}

/**
 * True when `error` is a Postgres unique-constraint violation (SQLSTATE 23505),
 * e.g. from idx_user_tesla_email_lower on "User"(LOWER(tesla_email)).
 */
export function isUniqueViolation(error: unknown): boolean {
    return typeof error === 'object' && error !== null
        && (error as { code?: unknown }).code === '23505';
}

// Re-export all database row types
export * from './db-types';

