import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from './manage-trmnl-dev';

type Row = Record<string, unknown>;
const dev = vi.hoisted(() => ({
    sites: [] as { id: string; name: string }[],
    installations: [] as Row[],
    files: new Map<string, string>(),
    writes: [] as unknown[][],
}));

vi.mock('./bootstrap-env', () => ({}));
vi.mock('../src/lib/db', () => ({
    pool: {
        end: async () => {},
        query: async (sql: string, params: unknown[] = []) => {
            if (sql.includes('FROM "Site"')) return { rows: dev.sites.filter((site) => site.name === params[0]) };
            if (sql.trim().startsWith('SELECT')) return { rows: dev.installations.filter((row) => row.site_id === params[0]) };
            dev.writes.push(params);
            return { rows: [], rowCount: 0 };
        },
    },
}));
vi.mock('fs/promises', () => ({
    writeFile: async (file: string, text: string) => { dev.files.set(file, text); },
    readFile: async (file: string) => {
        const text = dev.files.get(file);
        if (text === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
        return text;
    },
}));

describe('manage-trmnl-dev', () => {
    const run = (command: string, siteName: string) => main([command, '--site-name', siteName]);

    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => {});
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        vi.spyOn(console, 'error').mockImplementation(() => {});
        dev.sites = [{ id: 'a', name: 'Oakridge' }, { id: 'b', name: 'Cedar House' }];
        dev.installations = [{ uuid: 'device-a', site_id: 'a' }, { uuid: 'device-b', site_id: 'b' }];
        dev.files.clear();
        dev.writes.length = 0;
    });
    afterEach(() => { vi.restoreAllMocks(); process.exitCode = 0; });

    it('restores a site from its own capture', async () => {
        await run('capture', 'Oakridge');
        await run('restore', 'Oakridge');

        expect(dev.writes[0]?.slice(0, 2)).toEqual(['device-a', 'a']);
    });

    it('never restores one site’s capture onto another', async () => {
        await run('capture', 'Oakridge');
        await run('restore', 'Cedar House');

        expect(dev.writes).toEqual([]);
    });

    it('changes nothing when two sites share the name', async () => {
        dev.sites.push({ id: 'c', name: 'Oakridge' });

        await run('clear', 'Oakridge');

        expect(dev.writes).toEqual([]);
        expect(process.exitCode).toBe(1);
    });
});
