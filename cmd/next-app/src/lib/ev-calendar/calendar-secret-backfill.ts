import type { BackfillOptions, BackfillQueryable, BackfillResult } from '../tesla-token-backfill';
import { activeKeyId, decryptSecret, encryptSecret } from '../token-crypto';

/** AAD context for a subscription's encrypted `.ics` URL: binds the ciphertext to its row. */
export const calendarUrlContext = (subscriptionId: string) => `SiteCalendarSubscription:url:${subscriptionId}`;

const SELECT_BATCH_SQL = `
    SELECT id, encrypted_url FROM "SiteCalendarSubscription"
    WHERE id > $1 AND NOT starts_with(encrypted_url, $3)
    ORDER BY id
    LIMIT $2
`;

// Guarded by the envelope just read, so a concurrent edit wins and the row is reported as raced.
const UPDATE_SQL = 'UPDATE "SiteCalendarSubscription" SET encrypted_url = $1 WHERE id = $2 AND encrypted_url = $3';

/**
 * Re-encrypts calendar URLs sealed under a non-active `TOKEN_ENCRYPTION_KEYS` entry, so the old key
 * can be retired. Run by `scripts/encrypt-tesla-tokens.ts` with the Tesla token backfill.
 */
export async function reencryptCalendarUrls(db: BackfillQueryable, options: BackfillOptions = {}): Promise<BackfillResult> {
    const batchSize = options.batchSize ?? 100;
    const result: BackfillResult = { scanned: 0, updated: 0, raced: 0 };
    let afterId = '';
    for (;;) {
        const { rows } = await db.query(SELECT_BATCH_SQL, [afterId, batchSize, `enc:v1:${activeKeyId()}:`]);
        if (rows.length === 0) break;
        for (const row of rows as unknown as Array<{ id: string; encrypted_url: string }>) {
            result.scanned++;
            afterId = row.id;
            if (options.dryRun) continue;
            const context = calendarUrlContext(row.id);
            const sealed = encryptSecret(decryptSecret(row.encrypted_url, context), context);
            const res = await db.query(UPDATE_SQL, [sealed, row.id, row.encrypted_url]);
            if (res.rowCount) result.updated++;
            else result.raced++;
        }
        options.onBatch?.({ ...result });
        if (rows.length < batchSize) break;
    }
    return result;
}
