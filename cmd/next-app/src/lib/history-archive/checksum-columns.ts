export type ChecksumColumn = 'checksum' | 'payload_checksum' | 'metadata_checksum' | 'latest_checksum';

/** Keep checksums in hex at the application boundary so digests and ETags stay stable. */
export function checksumHexSql(column: ChecksumColumn, alias = ''): string {
  return `encode(${alias}${column}_bin,'hex')`;
}
