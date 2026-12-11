import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.resolve(import.meta.dirname, '..');

function sourceFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return sourceFiles(full);
        return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
    });
}

// Battery Saver keeps a big job like charging the car off the Powerwall, to spare it the wear.
// It is not about saving charge for when rates spike (docs/voice-and-terms.md).
describe('Battery Saver copy', () => {
    it('never describes Battery Saver as saving charge for when rates spike', () => {
        const offenders = sourceFiles(SRC).filter(file =>
            /saves your (\S+ )?Powerwall charge for when rates spike/i.test(readFileSync(file, 'utf8')),
        );
        expect(offenders.map(file => path.relative(SRC, file))).toEqual([]);
    });
});
