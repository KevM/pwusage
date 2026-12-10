import { describe, expect, it } from 'vitest';
import { countryOptions } from './PublicPlanChooser';

describe('countryOptions', () => {
  it('leads with the most likely countries, then the rest by name without repeats', () => {
    const codes = countryOptions().map(option => option.code);

    expect(codes.slice(0, 4)).toEqual(['US', 'AU', 'CA', 'DE']);
    expect(countryOptions()[4].name).toBe('Afghanistan');
    expect(new Set(codes).size).toBe(codes.length);
  });
});
