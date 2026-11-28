import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CopyField, copyText } from './CopyField';

describe('CopyField', () => {
    it('shows the value as selectable, wrapping text with a Copy button', () => {
        const html = renderToStaticMarkup(<CopyField value="https://x.test/api/mcp" label="Server URL" />);
        expect(html).toContain('https://x.test/api/mcp');
        expect(html).toContain('break-all');
        expect(html).toContain('>Copy<');
    });

    it('reports success when the clipboard accepts the text', async () => {
        await expect(copyText('x', { writeText: () => Promise.resolve() })).resolves.toBe(true);
    });

    it('reports failure instead of throwing when the clipboard rejects', async () => {
        await expect(copyText('x', { writeText: () => Promise.reject(new Error('denied')) })).resolves.toBe(false);
    });

    it('reports failure when there is no clipboard', async () => {
        await expect(copyText('x', undefined as never)).resolves.toBe(false);
    });
});
