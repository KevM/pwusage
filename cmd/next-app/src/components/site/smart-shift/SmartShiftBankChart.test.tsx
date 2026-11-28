import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
    computeSmartShiftBarGeometry,
    type SmartShiftVerdict,
} from '@/lib/smart-shift-presentation';
import { SmartShiftBankChart } from './SmartShiftBankChart';

function makeOwedTornVerdict(): SmartShiftVerdict {
    return {
        title: 'Charge the car now',
        subtitle: 'No cheaper time today',
        isNow: true,
        claimsSaving: false,
        choices: [{ id: 'now', label: 'Now', price: '$3.50', caption: 'All Off-Peak' }],
        chartTitle: 'Distance to net zero',
        chartSubtitle: 'kWh owed or banked by Dec 1',
        rateBars: [
            {
                periodKey: 'OFF_PEAK',
                name: 'Off-Peak',
                rate: '$0.15/kWh',
                buyRate: 0.15,
                baselinePosition: 490, // 490 kWh owed -> above Net Zero
                recommended: {
                    runKwh: 23,
                    totalPosition: 513,
                    runLabel: '+23',
                    total: '513 kWh owed',
                    explanation: 'Off-Peak: 490 kWh owed without this job, 513 kWh owed with it.',
                },
                now: {
                    runKwh: 23,
                    totalPosition: 513,
                    runLabel: '+23',
                    total: '513 kWh owed',
                    explanation: 'Off-Peak: 490 kWh owed without this job, 513 kWh owed with it.',
                },
            },
        ],
        slot: null,
        why: "It's Off-Peak; this run is bought at the full rate.",
        notes: [],
        ruledOutNote: null,
        costBreakdowns: [],
        periodRows: [],
        assumptions: [],
        betterJobHint: null,
        projection: 'history',
    };
}

describe('SmartShiftBankChart', () => {
    it('aligns torn owed bars strictly above the Net zero line with no tear below zeroY', () => {
        const verdict = makeOwedTornVerdict();
        const geometry = computeSmartShiftBarGeometry(verdict.rateBars, null, 220, 'now');
        const html = renderToStaticMarkup(
            <SmartShiftBankChart
                verdict={verdict}
                selectedChoice="now"
                tappedPeriodKey={null}
                usesSolar={false}
                solarAttribution={null}
                onSelectBar={() => {}}
                onSelectSlot={() => {}}
            />,
        );

        // Net zero dashed line sits at exact geometry.zeroY
        const lineMatch = html.match(/<line[^>]*y1="([^"]+)"[^>]*y2="([^"]+)"/);
        expect(lineMatch).not.toBeNull();
        const zeroY = Number(lineMatch?.[1]);
        expect(zeroY).toBeCloseTo(geometry.zeroY, 6);
        expect(Number(lineMatch?.[2])).toBeCloseTo(geometry.zeroY, 6);

        // Both torn-bar paths (stump + upper stub) must have every Y coordinate <= zeroY
        const paths = [...html.matchAll(/<path[^>]*d="([^"]+)"/g)].map(m => m[1]);
        expect(paths.length).toBe(2);
        for (const d of paths) {
            const coords = [...d.matchAll(/[ML]\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)/g)];
            expect(coords.length).toBe(4);
            for (const match of coords) {
                const y = Number(match[2]);
                expect(y).toBeLessThanOrEqual(zeroY + 0.001);
            }
        }

        // Period name sits cleanly below zeroY
        expect(html).toContain('Off-Peak');
        expect(html).toContain('513 kWh owed');
        expect(html).toContain('+23');
        // When now is the only choice, show the explanation directly instead of the tap hint
        expect(html).toContain('Off-Peak: 490 kWh owed without this job, 513 kWh owed with it.');
        expect(html).not.toContain('Tap a bar to see what it means.');
    });
});
