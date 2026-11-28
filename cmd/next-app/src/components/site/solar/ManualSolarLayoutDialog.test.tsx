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

  it('gives every field a label associated by id, unique per system and panel group', () => {
    const html = renderToStaticMarkup(
      <ManualSolarLayoutDialog
        siteId="site-1"
        open={true}
        initialManual={{
          systems: [
            { faces: [{ panelCount: 10, panelWatts: 400 }, { panelCount: 8, panelWatts: 400 }] },
            { faces: [{ panelCount: 6, panelWatts: 350 }] },
          ],
        }}
        detectedResult={null}
        onClose={vi.fn()}
        onSaved={vi.fn()}
      />,
    );

    const inputIds = [...html.matchAll(/<input[^>]*\bid="([^"]+)"/g)].map(m => m[1]);
    const inputCount = [...html.matchAll(/<input\b/g)].length;
    const labelFors = new Set([...html.matchAll(/<label[^>]*\bfor="([^"]+)"/g)].map(m => m[1]));

    // 2 system fields per system + 4 per panel group: 2*2 + 3*4.
    expect(inputCount).toBe(16);
    expect(inputIds).toHaveLength(inputCount);
    expect(new Set(inputIds).size).toBe(inputIds.length);
    for (const id of inputIds) expect(labelFors.has(id)).toBe(true);
  });
});
