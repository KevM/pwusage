import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MemoryObjectStore } from './memory-object-store';
import { ArchiveReadError } from './object-store';
import { resolveArchivedPayloads, type PointerColumns } from './payload-resolver';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

function pointerRow(bucket: string, object: string, body: Buffer, offset: number, length: number): PointerColumns {
  return {
    payload: null,
    payload_checksum: sha(body.subarray(offset, offset + length)),
    archive_bucket: bucket,
    archive_object: object,
    archive_offset: offset,
    archive_length: length,
  };
}

async function fixture() {
  const store = new MemoryObjectStore('b');
  const parts = [Buffer.from('aaaa'), Buffer.from('bbbbbb'), Buffer.from('cc')];
  const body = Buffer.concat(parts);
  await store.put('k', body);
  const rows = [
    pointerRow('b', 'k', body, 0, 4),
    pointerRow('b', 'k', body, 4, 6),
    pointerRow('b', 'k', body, 10, 2),
  ];
  return { store, body, rows };
}

describe('resolveArchivedPayloads', () => {
  it('passes rows with a payload through without calling the store', async () => {
    const store = new MemoryObjectStore('b');
    let calls = 0;
    store.getRange = async () => { calls++; return Buffer.alloc(0); };
    const row: PointerColumns = { payload: Buffer.from('x'), payload_checksum: null, archive_bucket: null, archive_object: null, archive_offset: null, archive_length: null };
    expect(await resolveArchivedPayloads([row], store)).toEqual([row]);
    expect(await resolveArchivedPayloads([row], null)).toEqual([row]);
    expect(calls).toBe(0);
  });

  it('fills payloads from one ranged GET for adjacent days', async () => {
    const { store, rows } = await fixture();
    let calls = 0;
    const real = store.getRange.bind(store);
    store.getRange = async (...a) => { calls++; return real(...a); };
    const out = await resolveArchivedPayloads(rows, store);
    expect(calls).toBe(1);
    expect(out.map((r) => r.payload?.toString())).toEqual(['aaaa', 'bbbbbb', 'cc']);
    expect(rows[0].payload).toBeNull();
  });

  it('counts its GETs and the bytes they fetched in the counters it is given', async () => {
    const { store, body, rows } = await fixture();
    await store.put('k2', body);
    const counters = { r2Requests: 0, r2Bytes: 0 };
    await resolveArchivedPayloads([...rows, pointerRow('b', 'k2', body, 4, 6)], store, counters);
    expect(counters).toEqual({ r2Requests: 2, r2Bytes: 12 + 6 });
  });

  it('merges a 4096-byte gap but splits a 4097-byte gap', async () => {
    const store = new MemoryObjectStore('b');
    const body = Buffer.alloc(20000, 7);
    await store.put('k', body);
    let calls = 0;
    const real = store.getRange.bind(store);
    store.getRange = async (...a) => { calls++; return real(...a); };
    const rows = [pointerRow('b', 'k', body, 0, 10), pointerRow('b', 'k', body, 10 + 4096, 10), pointerRow('b', 'k', body, 10 + 4096 + 10 + 4097, 10)];
    const out = await resolveArchivedPayloads(rows, store);
    expect(calls).toBe(2);
    expect(out.every((r) => r.payload?.length === 10)).toBe(true);
  });

  it('fails loudly when R2 errors', async () => {
    const { store, rows } = await fixture();
    store.failNext('getRange', new ArchiveReadError('boom'));
    await expect(resolveArchivedPayloads(rows, store)).rejects.toBeInstanceOf(ArchiveReadError);
  });

  it('rejects a slice whose checksum does not match', async () => {
    const { store, rows } = await fixture();
    rows[1].payload_checksum = sha(Buffer.from('other'));
    await expect(resolveArchivedPayloads(rows, store)).rejects.toBeInstanceOf(ArchiveReadError);
  });

  it('refuses rows from another bucket', async () => {
    const dev = new MemoryObjectStore('pwusage-history-dev');
    let calls = 0;
    dev.getRange = async () => { calls++; return Buffer.alloc(0); };
    const row = pointerRow('pwusage-history-prod', 'k', Buffer.from('abcd'), 0, 4);
    await expect(resolveArchivedPayloads([row], dev)).rejects.toBeInstanceOf(ArchiveReadError);
    expect(calls).toBe(0);
  });

  it('fails when a pointer row has no object store', async () => {
    const row = pointerRow('b', 'k', Buffer.from('abcd'), 0, 4);
    await expect(resolveArchivedPayloads([row], null)).rejects.toBeInstanceOf(ArchiveReadError);
  });
});
