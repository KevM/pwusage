import { describe, expect, it, vi } from 'vitest';
import type { BackfillQueryable } from '../tesla-token-backfill';
import { decryptSecret, encryptSecret } from '../token-crypto';
import { calendarUrlContext, reencryptCalendarUrls } from './calendar-secret-backfill';

interface Row { id: string; encrypted_url: string }

function fakeDb(batches: Row[][], updateCounts: number[] = []) {
    const query = vi.fn(async (sql: string, params?: unknown[]) => {
        void params;
        if (sql.trimStart().startsWith('SELECT')) return { rows: batches.shift() ?? [], rowCount: 0 };
        return { rows: [], rowCount: updateCounts.shift() ?? 1 };
    });
    return { db: { query } as unknown as BackfillQueryable, query };
}

const updates = (query: { mock: { calls: unknown[][] } }) => query.mock.calls.filter(([sql]) => String(sql).includes('UPDATE'));

describe('reencryptCalendarUrls', () => {
    it('selects calendar URLs not under the active key and re-encrypts them, guarded by the old envelope', async () => {
        const original = process.env.TOKEN_ENCRYPTION_KEYS as string;
        const oldEnvelope = encryptSecret('https://cal.example/secret.ics', calendarUrlContext('sub-1'));
        process.env.TOKEN_ENCRYPTION_KEYS = `rotated:${Buffer.alloc(32, 7).toString('base64')},${original}`;
        try {
            const { db, query } = fakeDb([[{ id: 'sub-1', encrypted_url: oldEnvelope }]]);
            expect(await reencryptCalendarUrls(db, { batchSize: 10 })).toEqual({ scanned: 1, updated: 1, raced: 0 });
            const select = query.mock.calls.find(([sql]) => String(sql).trimStart().startsWith('SELECT'));
            expect(select?.[0]).toMatch(/NOT starts_with\(encrypted_url, \$3\)/);
            expect(select?.[1]).toEqual(['', 10, 'enc:v1:rotated:']);
            const [[sql, params]] = updates(query) as [[string, string[]]];
            expect(sql).toMatch(/WHERE id = \$2 AND encrypted_url = \$3/);
            expect(params[0]).toMatch(/^enc:v1:rotated:/);
            expect(decryptSecret(params[0], calendarUrlContext('sub-1'))).toBe('https://cal.example/secret.ics');
            expect(params.slice(1)).toEqual(['sub-1', oldEnvelope]);
        } finally {
            process.env.TOKEN_ENCRYPTION_KEYS = original;
        }
    });

    it('counts a lost compare-and-swap as raced, skips writes on a dry run, and pages by id', async () => {
        const envelope = encryptSecret('https://cal.example/a.ics', calendarUrlContext('a'));
        const raced = fakeDb([[{ id: 'a', encrypted_url: envelope }]], [0]);
        expect(await reencryptCalendarUrls(raced.db, { batchSize: 10 })).toMatchObject({ updated: 0, raced: 1 });

        const dry = fakeDb([[{ id: 'a', encrypted_url: envelope }, { id: 'b', encrypted_url: envelope }], []]);
        expect(await reencryptCalendarUrls(dry.db, { batchSize: 2, dryRun: true })).toEqual({ scanned: 2, updated: 0, raced: 0 });
        expect(updates(dry.query)).toEqual([]);
        expect(dry.query.mock.calls[1][1]).toEqual(['b', 2, expect.any(String)]);
    });
});
