import { describe, expect, it } from 'vitest';
import { CHECKSUM_COLUMNS, checksumHexSql, hexToBinSql } from './checksum-columns';

describe('checksum columns', () => {
  it('names a bytea twin for each hex checksum column', () => {
    expect(CHECKSUM_COLUMNS).toEqual(['checksum', 'payload_checksum', 'metadata_checksum', 'latest_checksum']);
  });

  it('reads a checksum as its bytea column in hex when set, else the hex column', () => {
    expect(checksumHexSql('payload_checksum')).toBe("COALESCE(encode(payload_checksum_bin,'hex'),payload_checksum)");
  });

  it('qualifies both columns with the alias', () => {
    expect(checksumHexSql('metadata_checksum', 'a.')).toBe("COALESCE(encode(a.metadata_checksum_bin,'hex'),a.metadata_checksum)");
  });

  it('decodes a hex parameter for the bytea column, passing NULL through', () => {
    expect(hexToBinSql('$8')).toBe("decode($8::text,'hex')");
  });
});
