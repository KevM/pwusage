import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ManageJobsDialog } from './ManageJobsDialog';

const noop = vi.fn(async () => undefined);

describe('ManageJobsDialog', () => {
    it('renders on the shared native Dialog, named by its heading', () => {
        const html = renderToStaticMarkup(
            <ManageJobsDialog
                open={true}
                jobs={[]}
                onClose={vi.fn()}
                onCreateJob={noop}
                onUpdateJob={noop}
                onDeleteJob={noop}
                onDuplicateJob={noop}
                onReorderJobs={noop}
            />,
        );

        expect(html).toMatch(/^<dialog[^>]*aria-labelledby="manage-jobs-title"/);
        expect(html).not.toContain('role="dialog"');
        expect(html).toContain('id="manage-jobs-title"');
    });

    it('renders nothing while closed', () => {
        const html = renderToStaticMarkup(
            <ManageJobsDialog
                open={false}
                jobs={[]}
                onClose={vi.fn()}
                onCreateJob={noop}
                onUpdateJob={noop}
                onDeleteJob={noop}
                onDuplicateJob={noop}
                onReorderJobs={noop}
            />,
        );
        expect(html).toBe('');
    });
});
