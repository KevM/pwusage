import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ManualSolarLayoutDialog } from './ManualSolarLayoutDialog';

describe('ManualSolarLayoutDialog', () => {
  it('renders dialog semantics and explicit tabIndex=0 on Add Panel Group, Cancel, and Save System', () => {
    const html = renderToStaticMarkup(
      <ManualSolarLayoutDialog
        siteId="site-1"
        open={true}
        initialManual={null}
        detectedResult={null}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    // The shared native Dialog provides focus containment, inertness and focus return.
    expect(html).toMatch(/^<dialog[^>]*aria-labelledby="solar-system-details-title"/);
    expect(html).not.toContain('role="dialog"');
    expect(html).toMatch(/<button[^>]*tabindex="0"[^>]*>Add Panel Group<\/button>/i);
    expect(html).toMatch(/<button[^>]*tabindex="0"[^>]*>Cancel<\/button>/i);
    expect(html).toMatch(/<button[^>]*tabindex="0"[^>]*>Save System<\/button>/i);
  });
});
