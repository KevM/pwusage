import { describe, expect, it } from 'vitest';
import { createDeferredCommit } from './use-deferred-commit';

/** A field whose "after this keystroke" timer runs only when the test says so. */
function field(isValid: (value: string) => boolean = value => value !== '') {
    const committed: string[] = [];
    let reverted = 0;
    let timers: (() => void)[] = [];
    const gate = createDeferredCommit({
        commit: value => committed.push(value),
        revert: () => { reverted++; },
        isValid,
        later: run => { timers.push(run); },
    });
    return {
        ...gate,
        committed,
        reverts: () => reverted,
        /** The keystroke is over; any later change did not come directly from it. */
        endKeystroke: () => { timers.forEach(run => run()); timers = []; },
        /** What a browser does when a key changes the value: keydown, then change at once. */
        press(key: string, value: string) {
            gate.keyDown(key);
            gate.change(value);
            timers.forEach(run => run());
            timers = [];
        },
    };
}

describe('createDeferredCommit', () => {
    it('commits a choice made in the popup or calendar at once', () => {
        const month = field();
        month.change('2026-10');
        expect(month.committed).toEqual(['2026-10']);
    });

    it('holds arrow key changes until Enter, then commits only the last', () => {
        const month = field();
        month.press('ArrowDown', '2026-10');
        month.press('ArrowDown', '2026-09');
        expect(month.committed).toEqual([]);
        month.keyDown('Enter');
        expect(month.committed).toEqual(['2026-09']);
        month.flush();
        expect(month.committed).toEqual(['2026-09']);
    });

    it('commits what was typed on leaving the field', () => {
        const date = field();
        date.press('1', '2026-01-05');
        date.press('2', '2026-12-05');
        date.flush();
        expect(date.committed).toEqual(['2026-12-05']);
    });

    // A Mac select opens its popup on an arrow key; the choice comes later.
    it('commits a choice that follows a key which only opened the popup', () => {
        const month = field();
        month.keyDown('ArrowDown');
        month.endKeystroke();
        month.change('2026-08');
        expect(month.committed).toEqual(['2026-08']);
    });

    // Back or Forward replaces what the field shows; the earlier edit must not load later.
    it('forgets the held value when the field is replaced from outside', () => {
        const date = field();
        date.press('ArrowDown', '2026-10-20');
        date.drop();
        date.keyDown('Enter');
        date.flush();
        expect(date.committed).toEqual([]);
        expect(date.reverts()).toBe(0);
    });

    it('drops the held value on Escape', () => {
        const month = field();
        month.press('ArrowDown', '2026-10');
        month.keyDown('Escape');
        month.flush();
        expect(month.committed).toEqual([]);
        expect(month.reverts()).toBe(1);
    });

    it('puts back the old value rather than commit an unfinished one', () => {
        const date = field(value => value >= '2015-01-01');
        date.press('2', '0002-12-05');
        date.keyDown('Enter');
        expect(date.committed).toEqual([]);
        expect(date.reverts()).toBe(1);
    });
});
