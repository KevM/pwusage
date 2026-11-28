import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(import.meta.dirname, '..');
const css = readFileSync(path.join(SRC, 'app/globals.css'), 'utf8');

function luminance(hex: string): number {
    const [r, g, b] = [1, 3, 5].map(at => {
        const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
}

/** Every `--theme-primary` in the stylesheet: the light one first, then the dark overrides. */
const [lightPrimary, ...darkPrimaries] = [...css.matchAll(/--theme-primary:\s*(#[0-9a-f]{6})/gi)].map(match => match[1]);

describe('theme contrast (WCAG AA, 4.5:1 for text)', () => {
    it('reads on white, and carries white button text, in light mode', () => {
        expect(contrast(lightPrimary, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    });

    it('reads on the dark page and card colors in dark mode', () => {
        expect(darkPrimaries.length).toBeGreaterThan(0);
        for (const primary of darkPrimaries) {
            for (const background of ['#0a0a0a', '#0f172b', '#1a1a1a']) {
                expect(contrast(primary, background)).toBeGreaterThanOrEqual(4.5);
            }
        }
    });
});

/** TRMNL screens are e-ink with their own palette; the style guide documents rather than ships. */
const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter(file => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .filter(file => !file.startsWith('lib/trmnl') && !file.startsWith('app/styleguide'));

function linesMatching(pattern: RegExp, unless?: RegExp): string[] {
    return sources.flatMap(file => readFileSync(path.join(SRC, file), 'utf8').split('\n')
        .map((line, index) => ({ line, at: `${file}:${index + 1}` }))
        .filter(({ line }) => pattern.test(line) && !unless?.test(line))
        .map(({ at, line }) => `${at}  ${line.trim().slice(0, 100)}`));
}

describe('text color classes', () => {
    it('give mid and dark text a dark-mode color', () => {
        const unprefixed = /(?<![:\w-])text-(gray|slate|zinc|red|green|emerald|amber|orange|blue|purple)-[5-9]00(?![\w-])/;
        // Icons are not text, and a surface that stays light in dark mode keeps its dark text.
        expect(linesMatching(unprefixed, /dark:text-|<svg|Icon|bg-amber-50 p-4|bg-bg-muted text-gray-900/)).toEqual([]);
    });

    it('do not use shades too faint for text on white', () => {
        const faint = /(?<![:\w-])(text-(gray|slate|zinc)-[34]00|text-green-[56]00|text-secondary|placeholder:text-gray-400)(?![\w-])/;
        // Allowed: dark surfaces (the TRMNL bezel), disabled controls and decorative icons.
        expect(linesMatching(faint, /<svg|aria-disabled|aria-disabled:|bg-zinc|tracking-\[0\.2em\]|strokeClassName|StrokeClassName/)).toEqual([]);
    });

    it('do not lighten the primary button on hover', () => {
        expect(linesMatching(/hover:bg-primary\//)).toEqual([]);
    });

    it('do not put primary text on the muted tint', () => {
        expect(linesMatching(/(?<![:\w-])bg-bg-muted [^"'`]*(?<![:\w-])text-primary|hover:text-primary [^"'`]*hover:bg-bg-muted/)).toEqual([]);
    });
});
