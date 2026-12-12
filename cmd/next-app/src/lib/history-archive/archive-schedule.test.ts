import { describe, expect, it } from 'vitest';
import { archivePassLeftWork } from './archive-schedule';
import type { ArchivePassSummary } from './run-archive-pass';

const idle: ArchivePassSummary = {
    swept: 0, rowsCompacted: 0, reauthRefetched: 0, monthsArchived: 0, yearsRolledUp: 0, yearFilesBuilt: 0,
    failed: 0, skipped: 0, stopped: 'done',
};

describe('archivePassLeftWork', () => {
    it('lets the gate wait a day after a pass that found nothing', () => {
        expect(archivePassLeftWork(idle)).toBe(false);
    });

    it.each([
        ['swept', { swept: 1 }], ['compacted', { rowsCompacted: 3 }], ['refetched', { reauthRefetched: 2 }],
        ['archived a month', { monthsArchived: 1 }], ['rolled up a year', { yearsRolledUp: 1 }],
        ['built a year file', { yearFilesBuilt: 1 }], ['failed a candidate', { failed: 1 }],
        ['skipped a busy candidate', { skipped: 1 }], ['ran out of budget', { stopped: 'budget' as const }],
        ['was rate limited', { stopped: 'rate-limited' as const }],
    ])('runs again at the next slot when the pass %s', (_label, over) => {
        expect(archivePassLeftWork({ ...idle, ...over })).toBe(true);
    });
});
