import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SiteLoadProfile } from '@/lib/smart-shift-jobs';
import { JobSelectorBar } from './JobSelectorBar';

const job = (id: string, name: string): SiteLoadProfile =>
    ({ id, name, kind: 'appliance', energyKwh: 2, durationHours: 1 }) as unknown as SiteLoadProfile;

describe('JobSelectorBar', () => {
    it('marks the selected job with aria-pressed in a named group, not a tablist without panels', () => {
        const html = renderToStaticMarkup(
            <JobSelectorBar
                jobs={[job('a', 'Dishwasher'), job('b', 'Dryer')]}
                selectedJobId="b"
                onSelectJob={vi.fn()}
                onManageJobs={vi.fn()}
                onQuickEditCar={vi.fn()}
            />,
        );

        expect(html).not.toMatch(/role="tab(list)?"/);
        expect(html).toMatch(/role="group"[^>]*aria-label="Saved jobs"/);
        expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>.*?Dishwasher/);
        expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>.*?Dryer/);
    });
});
