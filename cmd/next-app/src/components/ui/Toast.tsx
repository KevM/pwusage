'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

export interface ToastOptions {
    title: string;
    description?: string;
    variant?: 'default' | 'success' | 'warning' | 'danger';
    durationMs?: number;
}

interface ToastItem extends Required<Omit<ToastOptions, 'durationMs'>> {
    id: string;
    durationMs: number;
}

interface ToastContextValue {
    toast: (options: ToastOptions) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

const VARIANT_STYLES: Record<ToastItem['variant'], string> = {
    default: 'border-gray-200 bg-white text-gray-900 dark:border-slate-700 dark:bg-slate-900 dark:text-white',
    success: 'border-green-200 bg-green-50 text-green-900 dark:border-green-900 dark:bg-green-950/90 dark:text-green-200',
    warning: 'border-yellow-200 bg-yellow-50 text-yellow-900 dark:border-yellow-900 dark:bg-yellow-950/90 dark:text-yellow-200',
    danger: 'border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/90 dark:text-red-200',
};

type AriaNotifyDocument = Document & {
    ariaNotify?: (announcement: string) => void;
};

function ToastCard({ item, onDismiss }: { item: ToastItem; onDismiss: (id: string) => void }) {
    const [paused, setPaused] = useState(false);

    useEffect(() => {
        if (paused || item.durationMs <= 0) return;
        const timer = window.setTimeout(() => onDismiss(item.id), item.durationMs);
        return () => window.clearTimeout(timer);
    }, [item.id, item.durationMs, onDismiss, paused]);

    return (
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- pauses auto-dismiss on hover/focus; the close button handles interaction
        <div
            onMouseEnter={() => setPaused(true)}
            onMouseLeave={() => setPaused(false)}
            onFocus={() => setPaused(true)}
            onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                    setPaused(false);
                }
            }}
            className={`pointer-events-auto flex items-start justify-between gap-3 rounded-lg border p-3 shadow-md ${VARIANT_STYLES[item.variant]}`}
        >
            <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">{item.title}</p>
                {item.description ? <p className="mt-0.5 text-xs opacity-90">{item.description}</p> : null}
            </div>
            <button
                tabIndex={0}
                type="button"
                onClick={() => onDismiss(item.id)}
                aria-label={`Dismiss ${item.title}`}
                className="-mr-1 -mt-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md opacity-75 transition-opacity hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
            >
                <svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="h-4 w-4">
                    <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z" />
                </svg>
            </button>
        </div>
    );
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
    const [toasts, setToasts] = useState<ToastItem[]>([]);
    const [announcement, setAnnouncement] = useState<{ id: string; text: string } | null>(null);
    const regionRef = useRef<HTMLDivElement>(null);

    const dismiss = useCallback((id: string) => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
    }, []);

    const api = useMemo<ToastContextValue>(() => ({
        toast: ({ title, description = '', variant = 'default', durationMs = 3000 }: ToastOptions) => {
            const id = crypto.randomUUID();
            const toastItem: ToastItem = { id, title, description, variant, durationMs };
            setToasts((prev) => [...prev, toastItem]);

            const text = description ? `${title}. ${description}` : title;
            const doc = typeof document !== 'undefined' ? (document as AriaNotifyDocument) : null;
            if (doc && typeof doc.ariaNotify === 'function') {
                doc.ariaNotify(text);
            } else {
                setAnnouncement({ id, text });
            }
        },
    }), []);

    useEffect(() => {
        const region = regionRef.current;
        if (!region || typeof region.showPopover !== 'function') return;
        try {
            if (toasts.length > 0) {
                if (!region.matches(':popover-open')) region.showPopover();
            } else if (region.matches(':popover-open')) {
                region.hidePopover();
            }
        } catch {
            // Ignore environments where popover state cannot transition (e.g. detached nodes).
        }
    }, [toasts.length]);

    return (
        <ToastContext.Provider value={api}>
            {children}
            <div aria-live="polite" aria-atomic="true" className="sr-only">
                {announcement ? <span key={announcement.id}>{announcement.text}</span> : null}
            </div>
            <div
                ref={regionRef}
                popover="manual"
                role="region"
                aria-label="Notifications"
                className="toast-region pointer-events-none w-[calc(100vw-2rem)] max-w-sm flex-col gap-2"
            >
                {toasts.map((t) => (
                    <ToastCard key={t.id} item={t} onDismiss={dismiss} />
                ))}
            </div>
        </ToastContext.Provider>
    );
}

export function useToast() {
    const ctx = useContext(ToastContext);
    if (!ctx) throw new Error('useToast must be used within ToastProvider');
    return ctx;
}
