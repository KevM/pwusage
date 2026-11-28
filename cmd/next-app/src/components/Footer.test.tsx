import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Footer } from './Footer';

describe('Footer', () => {
    it('points visitors to the iOS app page', () => {
        const html = renderToStaticMarkup(<Footer />);
        expect(html).toContain('href="/ios"');
        expect(html).toContain('iPhone App (Beta)');
    });

    it('points users to the AI assistant setup page', () => {
        const html = renderToStaticMarkup(<Footer />);
        expect(html).toContain('href="/mcp"');
        expect(html).toContain('Use with AI assistants');
    });

    it('is site chrome, so an embedding app can hide it', () => {
        expect(renderToStaticMarkup(<Footer />)).toContain('<footer data-site-chrome="true"');
    });
});
