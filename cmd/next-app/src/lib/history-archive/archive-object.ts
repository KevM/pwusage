import { createHash, randomBytes } from 'node:crypto';

export interface PackDay {
  dayStart: Date;
  payload: Buffer;
  payloadChecksum: string;
}

export interface PackedEntry {
  dayStart: Date;
  offset: number;
  length: number;
  checksum: string;
}

export const FOOTER_BYTES = 16;
const MAGIC = 'PWHA';
const VERSION = 1;

function sha256Hex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Layout: [payload_0 … payload_n][index JSON][footer].
 * Footer = "PWHA" + u32BE version + u32BE indexOffset + u32BE indexLength.
 */
export function packArchiveObject(days: PackDay[]): { body: Buffer; entries: PackedEntry[] } {
  const entries: PackedEntry[] = [];
  const parts: Buffer[] = [];
  let offset = 0;
  let prev: number | null = null;
  for (const d of days) {
    const t = d.dayStart.getTime();
    if (prev !== null && t <= prev) {
      throw new Error(`archive days must be strictly ascending: ${d.dayStart.toISOString()}`);
    }
    prev = t;
    if (sha256Hex(d.payload) !== d.payloadChecksum) {
      throw new Error(`payload checksum mismatch for ${d.dayStart.toISOString()}`);
    }
    entries.push({ dayStart: d.dayStart, offset, length: d.payload.length, checksum: d.payloadChecksum });
    parts.push(d.payload);
    offset += d.payload.length;
  }
  const index = Buffer.from(
    JSON.stringify(
      entries.map((e) => ({ d: e.dayStart.toISOString(), o: e.offset, l: e.length, c: e.checksum })),
    ),
    'utf8',
  );
  const footer = Buffer.alloc(FOOTER_BYTES);
  footer.write(MAGIC, 0, 'ascii');
  footer.writeUInt32BE(VERSION, 4);
  footer.writeUInt32BE(offset, 8);
  footer.writeUInt32BE(index.length, 12);
  return { body: Buffer.concat([...parts, index, footer]), entries };
}

export function parseFooter(tail: Buffer): { indexOffset: number; indexLength: number } {
  if (tail.length !== FOOTER_BYTES) throw new Error(`archive footer must be ${FOOTER_BYTES} bytes`);
  if (tail.toString('ascii', 0, 4) !== MAGIC) throw new Error('archive footer has bad magic');
  const version = tail.readUInt32BE(4);
  if (version !== VERSION) throw new Error(`unsupported archive version ${version}`);
  return { indexOffset: tail.readUInt32BE(8), indexLength: tail.readUInt32BE(12) };
}

export function parseIndex(bytes: Buffer): PackedEntry[] {
  const raw = JSON.parse(bytes.toString('utf8')) as { d: string; o: number; l: number; c: string }[];
  return raw.map((r) => ({ dayStart: new Date(r.d), offset: r.o, length: r.l, checksum: r.c }));
}

const revPart = (rev?: string) => (rev ? `.${rev}` : '');

export function monthKey(o: { prefix: string; siteId: string; year: number; month: number; rev?: string }): string {
  const mm = String(o.month).padStart(2, '0');
  return `${o.prefix}v1/${o.siteId}/${o.year}-${mm}${revPart(o.rev)}.bin`;
}

export function yearKey(o: { prefix: string; siteId: string; year: number; rev?: string }): string {
  return `${o.prefix}v1/${o.siteId}/${o.year}${revPart(o.rev)}.bin`;
}

export function newRevisionSuffix(): string {
  return randomBytes(4).toString('hex');
}
