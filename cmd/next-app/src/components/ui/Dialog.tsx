'use client';

import React, { useLayoutEffect, useRef } from 'react';

interface DialogProps {
    /** Called on Escape. The parent closes the dialog by unmounting it. */
    onClose: () => void;
    /** Id of the heading that names the dialog. */
    labelledBy: string;
    /** False while it must stay open: a request is in flight, or the step is required. */
    dismissible?: boolean;
    className?: string;
    children: React.ReactNode;
}

/**
 * A modal on the native `<dialog>`: the page behind is inert, so Tab stays in the
 * dialog, and focus returns to whatever opened it.
 */
export function Dialog({ onClose, labelledBy, dismissible = true, className = 'max-w-md p-6', children }: DialogProps) {
    const ref = useRef<HTMLDialogElement>(null);

    useLayoutEffect(() => {
        const dialog = ref.current;
        if (!dialog) return;
        const opener = document.activeElement as HTMLElement | null;
        if (!dialog.open) dialog.showModal();
        return () => {
            dialog.close();
            // After the commit, so an opener that was disabled with the dialog can take focus again.
            queueMicrotask(() => {
                if (opener?.isConnected && document.activeElement === document.body) opener.focus();
            });
        };
    }, []);

    return (
        <dialog
            ref={ref}
            aria-labelledby={labelledBy}
            onCancel={(event) => {
                if (event.target !== event.currentTarget) return;
                event.preventDefault();
                if (dismissible) onClose();
            }}
            onClose={() => {
                // A browser may close despite preventDefault (a second Escape).
                const dialog = ref.current;
                if (!dialog || dialog.open) return;
                if (dismissible) onClose();
                else dialog.showModal();
            }}
            className={`m-auto max-h-[90dvh] w-[calc(100%-2rem)] overflow-y-auto rounded-xl border border-gray-200 bg-bg-base text-left text-foreground shadow-2xl backdrop:bg-black/50 dark:border-gray-700 dark:bg-gray-900 ${className}`}
        >
            {children}
        </dialog>
    );
}
