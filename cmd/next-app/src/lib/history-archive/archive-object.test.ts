import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  FOOTER_BYTES,
  monthKey,
  newRevisionSuffix,
  packArchiveObject,
  parseFooter,
  parseIndex,
  yearKey,
  type PackDay,
} from './archive-object';

function day(iso: string, text: string): PackDay {
  const payload = Buffer.from(text);
  return {
    dayStart: new Date(iso),
    payload,
    payloadChecksum: createHash('sha256').update(payload).digest('hex'),
  };
}

const days = [
  day('2026-03-01T08:00:00.000Z', 'first'),
  day('2026-03-02T08:00:00.000Z', 'second-day'),
  day('2026-03-03T08:00:00.000Z', 'third'),
];

describe('archive object format', () => {
  it('round-trips entries through footer and index', () => {
    const { body, entries } = packArchiveObject(days);
    const { indexOffset, indexLength } = parseFooter(body.subarray(-FOOTER_BYTES));
    const parsed = parseIndex(body.subarray(indexOffset, indexOffset + indexLength));
    expect(parsed).toEqual(entries);
    expect(parsed).toHaveLength(3);
  });

  it('each entry slice hashes to its checksum', () => {
    const { body, entries } = packArchiveObject(days);
    for (const [i, e] of entries.entries()) {
      const slice = body.subarray(e.offset, e.offset + e.length);
      expect(slice.equals(days[i].payload)).toBe(true);
      expect(createHash('sha256').update(slice).digest('hex')).toBe(e.checksum);
    }
  });

  it('refuses unsorted days', () => {
    expect(() => packArchiveObject([days[1], days[0]])).toThrow();
  });

  it('refuses duplicate days', () => {
    expect(() => packArchiveObject([days[0], days[0]])).toThrow();
  });

  it('refuses a payload whose checksum does not match', () => {
    expect(() => packArchiveObject([{ ...days[0], payloadChecksum: 'deadbeef' }])).toThrow();
  });

  it('parseFooter rejects bad magic and version', () => {
    const { body } = packArchiveObject(days);
    const bad = Buffer.from(body.subarray(-FOOTER_BYTES));
    bad.write('XXXX', 0, 'ascii');
    expect(() => parseFooter(bad)).toThrow();
    const badVersion = Buffer.from(body.subarray(-FOOTER_BYTES));
    badVersion.writeUInt32BE(2, 4);
    expect(() => parseFooter(badVersion)).toThrow();
  });

  it('monthKey pads month and appends rev', () => {
    expect(monthKey({ prefix: 'dev/', siteId: 's', year: 2026, month: 3, rev: '0a1b2c3d' })).toBe(
      'dev/v1/s/2026-03.0a1b2c3d.bin',
    );
    expect(monthKey({ prefix: '', siteId: 's', year: 2026, month: 12 })).toBe('v1/s/2026-12.bin');
  });

  it('yearKey without rev', () => {
    expect(yearKey({ prefix: '', siteId: 's', year: 2026 })).toBe('v1/s/2026.bin');
    expect(yearKey({ prefix: '', siteId: 's', year: 2026, rev: 'abcdef01' })).toBe('v1/s/2026.abcdef01.bin');
  });

  it('newRevisionSuffix is 8 lowercase hex', () => {
    expect(newRevisionSuffix()).toMatch(/^[0-9a-f]{8}$/);
  });
});
