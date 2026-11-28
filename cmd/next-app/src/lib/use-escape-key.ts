'use client';

import { useEffect, useRef } from 'react';

/** Calls `onEscape` while `active`, for menus and popovers that are not modal dialogs. */
export function useEscapeKey(active: boolean, onEscape: () => void) {
    const handler = useRef(onEscape);
    useEffect(() => {
        handler.current = onEscape;
    });

    useEffect(() => {
        if (!active) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') handler.current();
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [active]);
}
