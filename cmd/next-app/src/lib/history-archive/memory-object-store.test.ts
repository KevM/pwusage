import { describe, expect, it } from 'vitest';
import { ArchiveReadError, ObjectExistsError } from './object-store';
import { MemoryObjectStore } from './memory-object-store';

async function collect(it: AsyncIterable<string>): Promise<string[]> {
  const out: string[] = [];
  for await (const k of it) out.push(k);
  return out;
}

describe('MemoryObjectStore', () => {
  it('put refuses an existing key', async () => {
    const s = new MemoryObjectStore('b');
    await s.put('k', Buffer.from('a'));
    await expect(s.put('k', Buffer.from('b'))).rejects.toBeInstanceOf(ObjectExistsError);
  });

  it('getRange returns exactly the slice', async () => {
    const s = new MemoryObjectStore('b');
    await s.put('k', Buffer.from('abcdef'));
    expect((await s.getRange('k', 2, 3)).toString()).toBe('cde');
  });

  it('getRange past the end throws ArchiveReadError', async () => {
    const s = new MemoryObjectStore('b');
    await s.put('k', Buffer.from('abcdef'));
    await expect(s.getRange('k', 4, 5)).rejects.toBeInstanceOf(ArchiveReadError);
    await expect(s.getRange('missing', 0, 1)).rejects.toBeInstanceOf(ArchiveReadError);
  });

  it('head returns size or null; delete removes', async () => {
    const s = new MemoryObjectStore('b');
    await s.put('k', Buffer.from('abc'));
    expect(await s.head('k')).toEqual({ size: 3 });
    await s.delete('k');
    expect(await s.head('k')).toBeNull();
  });

  it('list yields keys under a prefix only', async () => {
    const s = new MemoryObjectStore('b');
    for (const k of ['a/1', 'a/2', 'b/1']) await s.put(k, Buffer.from('x'));
    expect((await collect(s.list('a/'))).sort()).toEqual(['a/1', 'a/2']);
  });

  it('failNext makes the next call reject, once', async () => {
    const s = new MemoryObjectStore('b');
    s.failNext('put', new Error('boom'));
    await expect(s.put('k', Buffer.from('x'))).rejects.toThrow('boom');
    await expect(s.put('k', Buffer.from('x'))).resolves.toBeUndefined();
  });
});

describe('MemoryObjectStore signed reads', () => {
  it('signs a fake URL for an existing key with its expiry, and reads it back', async () => {
    const store = new MemoryObjectStore('bucket');
    await store.put('v1/s/days/2025.a.json.gz', Buffer.from('abc'), { contentType: 'application/gzip' });
    const url = await store.signedGetUrl('v1/s/days/2025.a.json.gz', 300);
    expect(url).toBe('memory://bucket/v1/s/days/2025.a.json.gz?expires=300');
    expect(store.contentType('v1/s/days/2025.a.json.gz')).toBe('application/gzip');
  });
});
