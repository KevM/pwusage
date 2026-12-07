import { describe, expect, it } from 'vitest';
import { TERMS_SECTIONS, termsPlainText, termsReviewPlaceholders } from './terms-of-use';

describe('terms of use', () => {
    it('covers every minimum term Apple requires in a custom EULA, plus the product-specific sections', () => {
        const ids = TERMS_SECTIONS.map((s) => s.id);
        for (const required of [
            'agreement', // acknowledgement: between developer and user, not Apple
            'license', // scope of license: non-transferable, Apple-branded products, Usage Rules
            'support-and-claims', // maintenance and support, product claims, IP claims
            'disclaimers', // warranty: Apple refund, no other Apple obligation
            'legal-compliance', // embargo and restricted-party representation
            'contact', // developer name, address, phone and email
            'third-party', // third-party terms of agreement
            'apple-beneficiary', // Apple as third-party beneficiary
            'tesla',
            'estimates',
            'powerwall-commands',
        ]) {
            expect(ids).toContain(required);
        }
        expect(new Set(ids).size).toBe(ids.length);
    });

    it('states that estimates are estimates and names both Powerwall-changing features', () => {
        const text = termsPlainText();
        expect(text).toMatch(/Smart Shift recommendations and savings are estimates/);
        expect(text).toMatch(/Your utility bill is the only authority/);
        expect(text).toMatch(/Battery Saver raises your Powerwall's backup reserve/);
        expect(text).toMatch(/Sync to Tesla sends pwusage's rate plan to your Powerwall/);
        expect(text).toMatch(/Tesla can change, limit, rate-limit or stop these services/);
    });

    it('is plain text App Store Connect will keep (no HTML or Markdown markup)', () => {
        const text = termsPlainText();
        expect(text).not.toMatch(/<[a-z/]/i);
        expect(text).not.toMatch(/\*\*|^#|\]\(/m);
    });

    it('follows the voice guide word list', () => {
        const text = termsPlainText();
        expect(text).not.toMatch(/\bTOU\b|Battery Hold|Load Timing|\btariff\b/i);
    });

    it('lists the review placeholders still to resolve', () => {
        const placeholders = termsReviewPlaceholders();
        expect(placeholders.every((p) => p.startsWith('[[REVIEW:') && p.endsWith(']]'))).toBe(true);
        expect(termsPlainText().match(/\[\[REVIEW:/g)?.length ?? 0).toBe(placeholders.length);
    });
});
