/**
 * Manual history archive pass (same work as /api/cron/archive-history, 10-minute budget).
 * Ignores HISTORY_ARCHIVE_ENABLED; uses HISTORY_ARCHIVE_KEY_PREFIX. Loads .env.local / .env first
 * (already exported variables win): DATABASE_URL, R2_* and HISTORY_ARCHIVE_KEY_PREFIX.
 * Prints the summary as JSON.
 *
 *   npx tsx scripts/archive-history.ts [--site <id>]... [--rollup]
 */
import './bootstrap-env';
import { pool } from '../src/lib/db';
import { assertBucketMatchesDatabase } from '../src/lib/history-archive/bucket-guard';
import { archiveKeyPrefix, objectStoreFromEnv } from '../src/lib/history-archive/config';
import { defaultHealDeps } from '../src/lib/history-archive/heal-before-archive';
import { runArchivePass } from '../src/lib/history-archive/run-archive-pass';

const BUDGET_MS = 10 * 60_000;

function parseArgs(args: string[]) {
  const siteIds: string[] = [];
  let rollup = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--rollup') rollup = true;
    else if (args[i] === '--site') {
      const value = args[++i];
      if (!value || value.startsWith('--')) throw new Error('Missing value for --site');
      siteIds.push(value);
    } else throw new Error(`Unknown argument ${args[i]}`);
  }
  return { siteIds: siteIds.length > 0 ? siteIds : null, rollup };
}

async function main() {
  const { siteIds, rollup } = parseArgs(process.argv.slice(2));
  const objects = objectStoreFromEnv();
  if (!objects) throw new Error('Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_HISTORY_BUCKET');
  await assertBucketMatchesDatabase(pool, objects, archiveKeyPrefix());
  const summary = await runArchivePass(
    { pool, objects, heal: defaultHealDeps(pool), prefix: archiveKeyPrefix(), now: () => new Date() },
    { siteIds, rollup, budgetMs: BUDGET_MS },
  );
  console.log(JSON.stringify(summary, null, 2));
}

main()
  .catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
