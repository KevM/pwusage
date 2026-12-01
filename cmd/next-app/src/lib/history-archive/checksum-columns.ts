/**
 * The four SHA-256 checksums of an `EnergyDayArchive` row, each stored twice during the move from
 * 64-character hex text to 32-byte bytea (migration 20261201125931_day_checksums_bytea): the hex
 * column (`checksum`) and its bytea twin (`checksum_bin`). A twin is NULL on a row not converted yet,
 * otherwise exactly the bytes of its hex column (a CHECK constraint holds it to that).
 *
 * Code works in hex strings throughout; these fragments are the only places SQL touches a twin:
 * read a checksum through `checksumHexSql`, write one through `hexToBinSql`. Dropping the hex columns
 * later means changing this file and the SQL functions, not every query.
 */
export const CHECKSUM_COLUMNS = ['checksum', 'payload_checksum', 'metadata_checksum', 'latest_checksum'] as const;

export type ChecksumColumn = (typeof CHECKSUM_COLUMNS)[number];

/**
 * The checksum as 64-character lowercase hex: its bytea twin when set, else the hex column. Byte-identical
 * to the hex column for every stored row, so digests and ETags built from it do not change.
 * `alias` is a table alias with its dot (`'a.'`), or empty.
 */
export function checksumHexSql(column: ChecksumColumn, alias = ''): string {
  return `COALESCE(encode(${alias}${column}_bin,'hex'),${alias}${column})`;
}

/** The bytea value of a hex SQL parameter or expression, for the twin column; NULL stays NULL. */
export function hexToBinSql(hex: string): string {
  return `decode(${hex}::text,'hex')`;
}
