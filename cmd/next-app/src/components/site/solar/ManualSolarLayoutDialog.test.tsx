import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { getNextDialogFocusIndex, ManualSolarLayoutDialog } from './ManualSolarLayoutDialog';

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

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toMatch(/<button[^>]*tabindex="0"[^>]*>Add Panel Group<\/button>/i);
    expect(html).toMatch(/<button[^>]*tabindex="0"[^>]*>Cancel<\/button>/i);
    expect(html).toMatch(/<button[^>]*tabindex="0"[^>]*>Save System<\/button>/i);
  });

  it('wraps Tab and Shift+Tab focus cleanly inside the dialog', () => {
    expect(getNextDialogFocusIndex(-1, 9, false)).toBe(0);
    expect(getNextDialogFocusIndex(-1, 9, true)).toBe(8);
    expect(getNextDialogFocusIndex(5, 9, false)).toBe(6);
    expect(getNextDialogFocusIndex(8, 9, false)).toBe(0);
    expect(getNextDialogFocusIndex(0, 9, true)).toBe(8);
    expect(getNextDialogFocusIndex(0, 0, false)).toBe(-1);
  });
});
