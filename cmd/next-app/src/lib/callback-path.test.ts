import { describe, expect, it } from 'vitest';
import { callbackPathWithQuery } from './callback-path';

describe('callbackPathWithQuery', () => {
    it('returns the bare path when there is no query', () => {
        expect(callbackPathWithQuery('/products', {})).toBe('/products');
    });

    it('keeps every gated query value, including repeated ones', () => {
        expect(callbackPathWithQuery('/site/abc', {
            view: 'settings',
            section: 'billing',
            billPricing: ['a b', 'c&d'],
        })).toBe('/site/abc?view=settings&section=billing&billPricing=a+b&billPricing=c%26d');
    });

    it('skips absent values', () => {
        expect(callbackPathWithQuery('/site/abc/usage', { date: undefined, start: '2026-11-01' })).toBe('/site/abc/usage?start=2026-11-01');
    });
});
