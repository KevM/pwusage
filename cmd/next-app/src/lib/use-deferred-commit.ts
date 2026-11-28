'use client';

import { useEffect, useRef, useState } from 'react';

/** Keys that change a select's or date field's value in place. Letters and digits do too. */
const EDITING_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Backspace', 'Delete']);

interface DeferredCommitOptions {
    commit: (value: string) => void;
    /** Show the committed value again. */
    revert: () => void;
    isValid: (value: string) => boolean;
    later: (run: () => void) => void;
}

/**
 * Decides when a field's value takes effect. A change made directly by a keystroke is held
 * until Enter or leaving the field, so arrowing through options or typing a date does not load
 * each one on the way. A choice from a popup or calendar commits at once.
 */
export function createDeferredCommit({ commit, revert, isValid, later }: DeferredCommitOptions) {
    let held: string | null = null;
    let fromKeystroke = false;

    const flush = () => {
        if (held === null) return;
        const value = held;
        held = null;
        if (isValid(value)) commit(value);
        else revert();
    };

    return {
        flush,
        /** Forgets a held value: the field was given a new one from outside. */
        drop() {
            held = null;
        },
        keyDown(key: string) {
            if (key === 'Enter') return flush();
            if (key === 'Escape' && held !== null) {
                held = null;
                return revert();
            }
            if (!EDITING_KEYS.has(key) && key.length !== 1) return;
            // The browser applies the key, and fires change, before any timer runs. A change that
            // arrives later came from a popup the key opened.
            fromKeystroke = true;
            later(() => { fromKeystroke = false; });
        },
        change(value: string) {
            if (fromKeystroke) {
                held = value;
                return;
            }
            held = null;
            if (isValid(value)) commit(value);
        },
    };
}

/**
 * Props for a controlled `<select>` or `<input>` whose change navigates or loads
 * (see `createDeferredCommit`). `onCommit` gets only valid values that differ from `value`.
 */
export function useDeferredCommit(value: string, onCommit: (value: string) => void, isValid: (value: string) => boolean = next => next !== '') {
    const [draft, setDraft] = useState(value);
    const [draftFor, setDraftFor] = useState(value);
    if (draftFor !== value) {
        setDraftFor(value);
        setDraft(value);
    }

    const latest = useRef({ value, onCommit, isValid });
    useEffect(() => {
        latest.current = { value, onCommit, isValid };
    });
    const gate = useRef<ReturnType<typeof createDeferredCommit>>(null);
    // A new value (Back, Forward, a button) replaces the draft, so any edit held against the
    // old one must not load later.
    useEffect(() => {
        gate.current?.drop();
    }, [value]);
    const getGate = () => gate.current ??= createDeferredCommit({
        commit: next => { if (next !== latest.current.value) latest.current.onCommit(next); },
        revert: () => setDraft(latest.current.value),
        isValid: next => latest.current.isValid(next),
        later: run => { setTimeout(run, 0); },
    });

    return {
        value: draft,
        onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => {
            setDraft(event.target.value);
            getGate().change(event.target.value);
        },
        onKeyDown: (event: React.KeyboardEvent) => {
            // Shortcuts, including Alt+Down which opens a popup, do not edit the value.
            if (!event.metaKey && !event.ctrlKey && !event.altKey) getGate().keyDown(event.key);
        },
        onBlur: () => getGate().flush(),
    };
}
