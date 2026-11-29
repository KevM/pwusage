import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ store: vi.fn(), sweep: vi.fn(), logEvent: vi.fn(), guard: vi.fn() }));
vi.mock('./bucket-guard', () => ({ assertBucketMatchesDatabase: mocks.guard }));
vi.mock('../db', () => ({ pool: { tag: 'pool' } }));
vi.mock('../observability', () => ({ logEvent: mocks.logEvent }));
vi.mock('./config', () => ({ objectStoreFromEnv: mocks.store, archiveKeyPrefix: () => 'dev/' }));
vi.mock('./sweep-tombstones', () => ({ sweepTombstones: mocks.sweep }));

import { MemoryObjectStore } from './memory-object-store';
import { purgeSiteObjects, sweepAfterDeletion } from './post-delete-sweep';

describe('sweepAfterDeletion', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.guard.mockResolvedValue(undefined);
    });

    it('skips silently when R2 is unconfigured', async () => {
        mocks.store.mockReturnValue(null);
        await sweepAfterDeletion();
        expect(mocks.sweep).not.toHaveBeenCalled();
        expect(mocks.logEvent).not.toHaveBeenCalled();
    });

    it('sweeps only delete_now tombstones', async () => {
        const objects = { bucket: 'b' };
        mocks.store.mockReturnValue(objects);
        mocks.sweep.mockResolvedValue({ deleted: 2, skipped: 0 });
        await sweepAfterDeletion();
        expect(mocks.sweep).toHaveBeenCalledWith({ pool: { tag: 'pool' }, objects }, expect.objectContaining({ onlyDeleteNow: true }));
    });

    it('checks the bucket against the database before sweeping', async () => {
        const objects = { bucket: 'b' };
        mocks.store.mockReturnValue(objects);
        mocks.sweep.mockResolvedValue({ deleted: 0, skipped: 0 });
        await sweepAfterDeletion(['s1']);
        expect(mocks.guard).toHaveBeenCalledWith({ tag: 'pool' }, objects, 'dev/');
    });

    it('aborts without sweeping or purging, and without throwing, on a bucket mismatch', async () => {
        const objects = new MemoryObjectStore('b');
        await objects.put('dev/v1/s1/2024.bin', Buffer.from('x'));
        mocks.store.mockReturnValue(objects);
        mocks.guard.mockRejectedValue(new Error('Refusing to run'));
        await expect(sweepAfterDeletion(['s1'])).resolves.toBeUndefined();
        expect(mocks.sweep).not.toHaveBeenCalled();
        expect(await objects.head('dev/v1/s1/2024.bin')).not.toBeNull();
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'history-archive.post-delete-sweep.bucket-mismatch', expect.anything());
    });

    it('logs and swallows failures', async () => {
        mocks.store.mockReturnValue({ bucket: 'b' });
        mocks.sweep.mockRejectedValue(new Error('r2 down'));
        await expect(sweepAfterDeletion()).resolves.toBeUndefined();
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'history-archive.post-delete-sweep.failed', expect.anything());
    });

    it('logs and swallows a failing site purge', async () => {
        const objects = new MemoryObjectStore('b');
        objects.failNext('list', new Error('r2 down'));
        mocks.store.mockReturnValue(objects);
        mocks.sweep.mockResolvedValue({ deleted: 0, skipped: 0 });
        await expect(sweepAfterDeletion(['s1'])).resolves.toBeUndefined();
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'history-archive.site-purge.failed', expect.anything());
    });
});

describe('purgeSiteObjects', () => {
    it('deletes every object of the site, tombstoned or not, and its tombstones, leaving other sites alone', async () => {
        const objects = new MemoryObjectStore('b');
        for (const key of ['dev/v1/s1/2024.bin', 'dev/v1/s1/2025-01.ab12cd34.bin', 'dev/v1/s10/2024.bin', 'dev/v1/s2/2024.bin']) {
            await objects.put(key, Buffer.from('x'));
        }
        const query = vi.fn().mockResolvedValue({ rows: [] });
        const deleted = await purgeSiteObjects({ pool: { query } as never, objects, prefix: 'dev/' }, ['s1']);
        expect(deleted).toBe(2);
        const left: string[] = [];
        for await (const key of objects.list('')) left.push(key);
        expect(left.sort()).toEqual(['dev/v1/s10/2024.bin', 'dev/v1/s2/2024.bin']);
        expect(query).toHaveBeenCalledWith(expect.stringContaining('ArchiveObjectTombstone'),
            ['b', ['dev/v1/s1/2024.bin', 'dev/v1/s1/2025-01.ab12cd34.bin']]);
    });
});
