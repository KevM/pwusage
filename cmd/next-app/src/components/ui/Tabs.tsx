'use client';

import React, { createContext, useContext, useId } from 'react';

interface TabsContextValue {
    value: string;
    onValueChange: (value: string) => void;
    baseId: string;
}

const TabsContext = createContext<TabsContextValue | null>(null);

interface TabsProps extends React.HTMLAttributes<HTMLDivElement> {
    value: string;
    onValueChange: (value: string) => void;
}

export function Tabs({ value, onValueChange, className = '', children, ...props }: TabsProps) {
    const baseId = useId();

    return (
        <TabsContext.Provider value={{ value, onValueChange, baseId }}>
            <div className={className} {...props}>{children}</div>
        </TabsContext.Provider>
    );
}

interface TabsListProps extends React.HTMLAttributes<HTMLDivElement> {
    /** `manual` moves focus only; use it where choosing a tab navigates. */
    activation?: 'automatic' | 'manual';
}

/** Every tab is in the tab order; arrow, Home and End keys also move between them. */
export function TabsList({ className = '', children, activation = 'automatic', onKeyDown, ...props }: TabsListProps) {
    const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
        onKeyDown?.(event);
        const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        const current = tabs.indexOf(event.target as HTMLButtonElement);
        const target = ({
            ArrowLeft: current - 1,
            ArrowRight: current + 1,
            Home: 0,
            End: tabs.length - 1,
        } as Record<string, number>)[event.key];
        if (current < 0 || target === undefined) return;
        event.preventDefault();
        const next = tabs[(target + tabs.length) % tabs.length];
        next.focus();
        if (activation === 'automatic') next.click();
    };

    return (
        // eslint-disable-next-line jsx-a11y/interactive-supports-focus -- the tabs inside take focus, not the list
        <div className={`inline-flex max-w-full overflow-x-auto rounded-full bg-gray-100 p-1.5 shadow-inner dark:bg-slate-800 ${className}`} role="tablist" onKeyDown={handleKeyDown} {...props}>
            {children}
        </div>
    );
}

interface TabsTriggerProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
    value: string;
}

export function TabsTrigger({ value, className = '', children, ...props }: TabsTriggerProps) {
    const ctx = useContext(TabsContext);
    if (!ctx) throw new Error('TabsTrigger must be used inside Tabs');

    const isActive = ctx.value === value;

    return (
        <button
            tabIndex={0}
            type="button"
            role="tab"
            id={`${ctx.baseId}-tab-${value}`}
            aria-selected={isActive}
            onClick={() => ctx.onValueChange(value)}
            className={`shrink-0 rounded-full border border-transparent px-4 py-2 text-sm font-medium transition-colors ${isActive ? 'bg-white text-gray-900 shadow-sm dark:bg-slate-700 dark:text-white forced-colors:border-[Highlight]' : 'text-gray-600 hover:text-gray-900 dark:text-gray-300 dark:hover:text-white'} ${className}`}
            {...props}
        >
            {children}
        </button>
    );
}

interface TabsContentProps extends React.HTMLAttributes<HTMLDivElement> {
    value: string;
}

export function TabsContent({ value, className = '', children, ...props }: TabsContentProps) {
    const ctx = useContext(TabsContext);
    if (!ctx) throw new Error('TabsContent must be used inside Tabs');
    if (ctx.value !== value) return null;

    return (
        <div role="tabpanel" id={`${ctx.baseId}-panel-${value}`} aria-labelledby={`${ctx.baseId}-tab-${value}`} className={className} {...props}>
            {children}
        </div>
    );
}
