'use client';

import React, { useId } from 'react';

const ARROW_STEPS: Record<string, number> = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 };

/**
 * A radio that is its own Tab stop. Browsers make a radio group a single stop, leaving the
 * other options unreachable, and Safari counts unnamed radios as one group. So each gets a
 * unique name and `name` cannot be passed. Keep it controlled (`checked`) so one stays chosen,
 * and group options in a `<fieldset>`: the arrow keys move and choose within it.
 */
export const Radio = React.forwardRef<HTMLInputElement, Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'name'>>(
    ({ className = '', onKeyDown, ...props }, ref) => {
        const name = useId();
        const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
            onKeyDown?.(event);
            const step = ARROW_STEPS[event.key];
            const group = event.currentTarget.closest('fieldset');
            if (!step || !group) return;
            const radios = Array.from(group.querySelectorAll<HTMLInputElement>('input[type="radio"]:not(:disabled)'));
            const next = radios[(radios.indexOf(event.currentTarget) + step + radios.length) % radios.length];
            event.preventDefault();
            next.focus();
            next.click();
        };

        return (
            // eslint-disable-next-line no-restricted-syntax -- the one raw radio
            <input
                tabIndex={0}
                type="radio"
                name={name}
                className={`h-4 w-4 rounded-full border border-gray-300 dark:border-slate-700 text-primary focus:ring-primary focus:ring-offset-2 dark:bg-slate-800 dark:ring-offset-slate-900 dark:checked:bg-primary transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${className}`}
                ref={ref}
                onKeyDown={handleKeyDown}
                {...props}
            />
        );
    }
);
Radio.displayName = 'Radio';
