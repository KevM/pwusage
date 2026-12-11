/**
 * Re-render public/social/trmnl-demo.png (the /trmnl link-preview screen) from the real TRMNL
 * renderer, so the preview matches what the plugin draws today. Re-run whenever the screen changes:
 *
 *   npx tsx scripts/render-trmnl-demo-png.ts
 *
 * Needs Google Chrome (set CHROME_PATH if it is not in the default macOS location) and network
 * access for TRMNL's stylesheet and fonts. The clock reads 1:30 PM Pacific today so the screen
 * shows a midday Off-Peak moment; the billing-cycle dates follow today.
 */
import dotenv from 'dotenv';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

const CHROME =
    process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUTPUT = path.resolve(__dirname, '..', 'public', 'social', 'trmnl-demo.png');

/** Today at 1:30 PM in America/Los_Angeles (the demo screen's time zone), as a UTC instant. */
function middayPacificToday(): Date {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
    for (const offset of ['-08:00', '-07:00']) {
        const candidate = new Date(`${today}T13:30:00${offset}`);
        const hour = new Intl.DateTimeFormat('en-US', {
            timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23',
        }).format(candidate);
        if (hour === '13') return candidate;
    }
    throw new Error(`Could not place 1:30 PM Pacific on ${today}`);
}

async function main(): Promise<void> {
    const { renderTrmnlDemoDocument } = await import('../src/lib/trmnl/demo-screen');
    const work = mkdtempSync(path.join(tmpdir(), 'trmnl-demo-'));
    try {
        const page = path.join(work, 'screen.html');
        writeFileSync(page, renderTrmnlDemoDocument(middayPacificToday()));
        execFileSync(CHROME, [
            '--headless=new',
            '--disable-gpu',
            '--hide-scrollbars',
            '--force-device-scale-factor=1',
            `--user-data-dir=${path.join(work, 'profile')}`,
            '--window-size=800,480',
            '--virtual-time-budget=10000',
            `--screenshot=${OUTPUT}`,
            `file://${page}`,
        ], { stdio: 'ignore' });
        console.log(`Wrote ${path.relative(process.cwd(), OUTPUT)}`);
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
}

main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
});
