'use client';

import { useState } from 'react';
import { Button } from './Button';

/** Copies text, returning false instead of throwing when the clipboard is missing or refuses. */
export async function copyText(
    text: string,
    clipboard: Pick<Clipboard, 'writeText'> | undefined = typeof navigator === 'undefined' ? undefined : navigator.clipboard,
): Promise<boolean> {
    if (!clipboard) return false;
    try {
        await clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
}

/** A value shown as selectable text, so it stays usable when copying fails, with a Copy button. */
export function CopyField({ value, label }: { value: string; label: string }) {
    const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');

    return (
        <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
                <code aria-label={label} className="flex-1 min-w-0 break-all select-all rounded-md border border-border bg-bg-base px-3 py-2 text-sm">
                    {value}
                </code>
                <Button type="button" variant="outline" size="sm" onClick={() => void copyText(value).then(ok => setState(ok ? 'copied' : 'failed'))}>
                    {state === 'copied' ? 'Copied' : 'Copy'}
                </Button>
            </div>
            {state === 'failed' && (
                <p role="alert" className="text-sm text-red-600 dark:text-red-400">Couldn’t copy. Select the address and copy it.</p>
            )}
        </div>
    );
}
