/**
 * Measures R2 read latency for one archive object (rollout step 2). Hand-run; loads .env.local /
 * .env first for R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_HISTORY_BUCKET.
 * Prints p50/p95 in milliseconds for:
 *   day    one day's ranged GET (the first index entry)
 *   month  one month's range (the first ~31 index entries in one GET; a month object reads whole)
 *   whole  the whole object
 *
 *   npx tsx scripts/measure-archive-latency.ts --key <objectKey> [--runs 20]
 */
import './bootstrap-env';
import { FOOTER_BYTES, parseFooter, parseIndex } from '../src/lib/history-archive/archive-object';
import { objectStoreFromEnv } from '../src/lib/history-archive/config';
import type { ArchiveObjectStore } from '../src/lib/history-archive/object-store';

const USAGE = `Usage: npx tsx scripts/measure-archive-latency.ts --key <objectKey> [--runs 20]

Prints p50/p95 ms for a one-day ranged GET, a one-month range and the whole object.
Needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_HISTORY_BUCKET.`;

const MONTH_DAYS = 31;

function parseArgs(args: string[]): { key: string; runs: number } | 'help' {
  let key: string | null = null;
  let runs = 20;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') return 'help';
    const value = args[i + 1];
    if (arg === '--key' || arg === '--runs') {
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}`);
      i++;
      if (arg === '--key') key = value;
      else {
        runs = Number(value);
        if (!Number.isInteger(runs) || runs < 1) throw new Error('--runs must be a positive integer');
      }
    } else throw new Error(`Unknown argument ${arg}`);
  }
  if (!key) throw new Error('Missing --key');
  return { key, runs };
}

export function percentile(sorted: number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

async function time(runs: number, fn: () => Promise<unknown>): Promise<{ p50: number; p95: number }> {
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    await fn();
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  return { p50: percentile(samples, 50), p95: percentile(samples, 95) };
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed === 'help') {
    console.log(USAGE);
    return;
  }
  const { key, runs } = parsed;
  const objects: ArchiveObjectStore | null = objectStoreFromEnv();
  if (!objects) throw new Error('Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_HISTORY_BUCKET');

  const head = await objects.head(key);
  if (!head) throw new Error(`No object at ${key}`);
  const { indexOffset, indexLength } = parseFooter(await objects.getRange(key, head.size - FOOTER_BYTES, FOOTER_BYTES));
  const entries = parseIndex(await objects.getRange(key, indexOffset, indexLength));
  if (entries.length === 0) throw new Error(`${key} has no days`);

  const first = entries[0];
  const monthEntries = entries.slice(0, MONTH_DAYS);
  const last = monthEntries[monthEntries.length - 1];
  const monthStart = first.offset;
  const monthLength = last.offset + last.length - monthStart;
  const isMonthObject = entries.length <= MONTH_DAYS;

  const results: Record<string, { p50: number; p95: number }> = {
    day: await time(runs, () => objects.getRange(key, first.offset, first.length)),
    month: await time(runs, () =>
      isMonthObject ? objects.getRange(key, 0, head.size) : objects.getRange(key, monthStart, monthLength)),
    whole: await time(runs, () => objects.getRange(key, 0, head.size)),
  };

  console.log(`${key}: ${head.size} bytes, ${entries.length} days, ${runs} runs`);
  for (const [name, { p50, p95 }] of Object.entries(results)) {
    console.log(`${name.padEnd(6)} p50 ${p50.toFixed(1)} ms   p95 ${p95.toFixed(1)} ms`);
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
