import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ store: vi.fn(), sweep: vi.fn(), logEvent: vi.fn() }));
vi.mock('../db', () => ({ pool: { tag: 'pool' } }));
vi.mock('../observability', () => ({ logEvent: mocks.logEvent }));
vi.mock('./config', () => ({ objectStoreFromEnv: mocks.store }));
vi.mock('./sweep-tombstones', () => ({ sweepTombstones: mocks.sweep }));

import { sweepAfterDeletion } from './post-delete-sweep';

describe('sweepAfterDeletion', () => {
    beforeEach(() => vi.clearAllMocks());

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

    it('logs and swallows failures', async () => {
        mocks.store.mockReturnValue({ bucket: 'b' });
        mocks.sweep.mockRejectedValue(new Error('r2 down'));
        await expect(sweepAfterDeletion()).resolves.toBeUndefined();
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'history-archive.post-delete-sweep.failed', expect.anything());
    });
});
