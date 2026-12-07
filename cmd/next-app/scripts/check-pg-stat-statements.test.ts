import { describe, expect, it } from 'vitest';
import {
    formatStatReport,
    guardStatStatementsEnv,
    normalizeStatRow,
    orderColumn,
    parseStatStatementsArgs,
    selectTopQueries,
    type StatStatementRow,
} from '../src/lib/pg-stat-statements';

function row(overrides: Partial<StatStatementRow> = {}): StatStatementRow {
    return {
        query: 'SELECT * FROM "Site"',
        calls: 10,
        rows: 100,
        totalTimeMs: 500,
        meanTimeMs: 50,
        maxTimeMs: 120,
        stddevTimeMs: 20,
        ...overrides,
    };
}

describe('guardStatStatementsEnv', () => {
    it('refuses when DEV_DATABASE_URL is missing or blank', () => {
        expect(guardStatStatementsEnv({}).ok).toBe(false);
        expect(guardStatStatementsEnv({ DEV_DATABASE_URL: '  ' }).ok).toBe(false);
    });

    it('refuses NODE_ENV=production even with a dev URL', () => {
        const result = guardStatStatementsEnv({ DEV_DATABASE_URL: 'postgresql://x', NODE_ENV: 'production' });
        expect(result.ok).toBe(false);
        if (!result.ok) expect(result.error).toContain('production');
    });

    it('allows a dev URL with a non-production NODE_ENV', () => {
        expect(guardStatStatementsEnv({ DEV_DATABASE_URL: 'postgresql://x', NODE_ENV: 'development' }))
            .toEqual({ ok: true, devDatabaseUrl: 'postgresql://x' });
        expect(guardStatStatementsEnv({ DEV_DATABASE_URL: '  postgresql://x  ' }))
            .toEqual({ ok: true, devDatabaseUrl: 'postgresql://x' });
    });
});

describe('parseStatStatementsArgs', () => {
    it('defaults to top 10 ordered by rows', () => {
        expect(parseStatStatementsArgs([])).toEqual({ ok: true, top: 10, order: 'rows' });
    });

    it('parses --top and --order', () => {
        expect(parseStatStatementsArgs(['--top', '25', '--order', 'total_time'])).toEqual({
            ok: true,
            top: 25,
            order: 'total_time',
        });
    });

    it('rejects invalid tops', () => {
        expect(parseStatStatementsArgs(['--top']).ok).toBe(false);
        expect(parseStatStatementsArgs(['--top', 'abc']).ok).toBe(false);
        expect(parseStatStatementsArgs(['--top', '0']).ok).toBe(false);
        expect(parseStatStatementsArgs(['--top', '101']).ok).toBe(false);
        expect(parseStatStatementsArgs(['--top', '10.5']).ok).toBe(false);
    });

    it('rejects invalid orders', () => {
        expect(parseStatStatementsArgs(['--order']).ok).toBe(false);
        expect(parseStatStatementsArgs(['--order', 'bogus']).ok).toBe(false);
    });

    it('rejects unknown arguments', () => {
        expect(parseStatStatementsArgs(['--bogus']).ok).toBe(false);
    });
});

describe('normalizeStatRow', () => {
    it('parses string numbers from int8 columns', () => {
        const normalized = normalizeStatRow({
            query: 'SELECT 1', calls: '42', rows: '1000', total_time: '12.5', mean_time: '0.3', max_time: '5.1', stddev_time: '1.2',
        });
        expect(normalized).toEqual({
            query: 'SELECT 1', calls: 42, rows: 1000, totalTimeMs: 12.5, meanTimeMs: 0.3, maxTimeMs: 5.1, stddevTimeMs: 1.2,
        });
    });

    it('tolerates missing or non-numeric values', () => {
        const normalized = normalizeStatRow({ query: 'SELECT 1' });
        expect(normalized.calls).toBe(0);
        expect(normalized.rows).toBe(0);
        expect(normalized.totalTimeMs).toBe(0);
    });
});

describe('selectTopQueries', () => {
    it('sorts by rows descending and limits', () => {
        const rows = [row({ rows: 10 }), row({ rows: 500 }), row({ rows: 200 })];
        const top = selectTopQueries(rows, 'rows', 2);
        expect(top.map(r => r.rows)).toEqual([500, 200]);
    });

    it('sorts by total_time and calls', () => {
        const rows = [row({ totalTimeMs: 10, calls: 1 }), row({ totalTimeMs: 900, calls: 5 })];
        expect(selectTopQueries(rows, 'total_time', 1)[0].totalTimeMs).toBe(900);
        expect(selectTopQueries(rows, 'calls', 1)[0].calls).toBe(5);
    });

    it('does not mutate the input', () => {
        const rows = [row({ rows: 1 }), row({ rows: 2 })];
        const copy = [...rows];
        selectTopQueries(rows, 'rows', 1);
        expect(rows).toEqual(copy);
    });
});

describe('formatStatReport', () => {
    it('renders a table with one line per query', () => {
        const report = formatStatReport([row({ rows: 1000 }), row({ rows: 50 })], 'rows');
        expect(report).toContain('Top 2 queries by total rows');
        expect(report).toContain('SELECT * FROM "Site"');
        expect(report.split('\n').filter(line => /^\d+ \|/.test(line))).toHaveLength(2);
    });

    it('truncates long queries', () => {
        const report = formatStatReport([row({ query: 'SELECT '.repeat(50) })], 'rows');
        const queryLine = report.split('\n').find(line => line.startsWith('1 |'))!;
        expect(queryLine.length).toBeLessThan(200);
        expect(queryLine).toContain('…');
    });

    it('reports empty input without a table', () => {
        expect(formatStatReport([], 'rows')).toContain('No statements recorded');
    });
});

describe('orderColumn', () => {
    it('whitelists the SQL order column', () => {
        expect(orderColumn('rows')).toBe('rows');
        expect(orderColumn('total_time')).toBe('total_exec_time');
        expect(orderColumn('calls')).toBe('calls');
    });
});
