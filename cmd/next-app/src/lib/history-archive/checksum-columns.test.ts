import { describe, expect, it } from 'vitest';
import { checksumHexSql } from './checksum-columns';

describe('checksum columns', () => {
  it('encodes the binary checksum as hex', () => {
    expect(checksumHexSql('payload_checksum')).toBe("encode(payload_checksum_bin,'hex')");
    expect(checksumHexSql('metadata_checksum', 'a.')).toBe("encode(a.metadata_checksum_bin,'hex')");
  });
});
