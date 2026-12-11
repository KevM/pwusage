# About Page Refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refresh `/about`: four text-free scenario frames in place of the old infographic, a live sample bill in place of the old screenshot, an up-to-date feature list, no glossary.

**Architecture:** The About page stays a server component. Scenario frames are static PNGs in `public/about/` rendered with `next/image`. The bill section renders the existing client cards (`BillEstimateHeaderCard`, `BillOutlookLanesCard`) with a `BillOutlookViewModel` built by a pure function, so it tracks the real bill UI.

**Tech Stack:** Next.js App Router, React, Tailwind, Vitest (`renderToStaticMarkup`).

**Spec:** `docs/superpowers/specs/2026-12-11-about-page-refresh-design.md`

## Global Constraints

- All copy follows `docs/voice-and-terms.md`: Smart Shift, Battery Saver, rate plan, rate period, Peak/Off-Peak (never "On-Peak"), "about"/"estimated" for estimates, no exclamation marks, never promise a saving.
- No text, prices or logos in images; labels and rates in HTML.
- Example rates: export credit **$0.055/kWh**, Peak **$0.31/kWh**; 500 kWh → sold **$27.50**, bought back **$155.00**, **$127.50** more.
- Raw links/buttons carry `tabIndex={0}`; text meets 4.5:1 in light and dark (`src/app/contrast.test.ts`, `src/components/keyboard-access.test.tsx`).
- Prefer theme tokens (`text-foreground`, `bg-bg-base`, …) over hardcoded gray + `dark:` pairs where the page touches styling.
- Work in `cmd/next-app`; verify with `npm run lint && npm run typecheck && npm test -- --run && npm run build`.

## Review Focus

- **Narrow phone width (375px):** frame pairs stack, no horizontal scroll, captions stay under their images — check in the visual step of Task 3.
- **Dark mode:** light-background frames sit on a dark page; give them a rounded border so they read as cards, not glare — visual step of Task 3.
- **Sample bill dates drift:** a fixed cycle would show a stale month; the model is built relative to `now` — Task 2 test `cycle contains now`.
- **Bill cards hiding themselves:** `isIncompleteAttribution: true` or empty points would render nothing — Task 2 test asserts the page markup contains the header card's estimate.
- **Other users of the old images:** `no-powerwall-yet.tsx` also uses `/energy-arbitrage.png` — Task 1 moves it to a new frame before deleting the file.

---

### Task 1: Scenario frames

**Files:**
- Create: `cmd/next-app/public/about/grid-midday.png`, `grid-evening.png`, `battery-midday.png`, `battery-evening.png` (copied from `/private/tmp/claude-501/-Users-kevm-github-pwusage/8842e609-e081-4058-8667-7c8a764c4cd7/scratchpad/arbitrage/frames/`, after the user approves them; run through `pngquant` or similar if over ~400 KB each)
- Create: `cmd/next-app/src/app/about/arbitrage-scenarios.tsx`
- Modify: `cmd/next-app/src/app/about/page.tsx` (replace infographic section and the old example card)
- Modify: `cmd/next-app/src/components/no-powerwall-yet.tsx` (use `/about/battery-evening.png`, width 1280 height 960, alt describing the battery powering the home in the evening)
- Delete: `cmd/next-app/public/energy-arbitrage.png`
- Test: `cmd/next-app/src/app/about/page.test.tsx`

**Interfaces:**
- Produces: `export function ArbitrageScenarios(): JSX.Element` — two blocks, "Without a battery" and "With a Powerwall", each an `h3`, a two-image grid (`grid grid-cols-1 sm:grid-cols-2 gap-3`) and a paragraph; then the example card.

- [ ] **Step 1: Write the failing test** in `page.test.tsx`:

```tsx
const html = renderToStaticMarkup(<AboutPage />);
it('shows the four scenario frames', () => {
    for (const f of ['grid-midday', 'grid-evening', 'battery-midday', 'battery-evening'])
        expect(html).toContain(`/about/${f}.png`);
    expect(html).not.toContain('energy-arbitrage');
});
it('prices the example at midday credit and Peak', () => {
    for (const s of ['$0.055', '$0.31', '$27.50', '$155.00', '$127.50']) expect(html).toContain(s);
    expect(html).not.toMatch(/On-Peak/);
});
```
(`next/image` escapes `src` into `/_next/image?url=%2Fabout%2F…` in some setups; if so assert on the encoded form.)

- [ ] **Step 2:** `npm test -- --run src/app/about/page.test.tsx` → FAIL.
- [ ] **Step 3:** Implement `ArbitrageScenarios` and wire it into the "Time of Use rate plans" section after the intro paragraph. Each image: `width={1280} height={960}`, `className="h-auto w-full rounded-xl border border-border"`, alt text describing the scene (e.g. "Midday: extra solar flows from the roof to the grid"). Example card heading: "Example: 500 kWh of extra solar a month".
- [ ] **Step 4:** Update `no-powerwall-yet.tsx`; `grep -rn energy-arbitrage src` is empty; delete the PNG.
- [ ] **Step 5:** Test passes.
- [ ] **Step 6:** Commit `feat(web): text-free arbitrage scenarios on the About page`.

### Task 2: Sample bill

**Files:**
- Create: `cmd/next-app/src/app/about/sample-bill-model.ts`
- Test: `cmd/next-app/src/app/about/sample-bill-model.test.ts`
- Modify: `cmd/next-app/src/app/about/page.tsx` ("Following your bill" section)
- Delete: `cmd/next-app/public/estimated-bill-v2.png`

**Interfaces:**
- Produces: `export function buildSampleBillModel(now: Date): BillOutlookViewModel` — cycle from the 1st of `now`'s month to the 1st of the next (timezone `America/Chicago`), `now` = the given date, three periods (Peak, Off-Peak, Super Off-Peak) whose costs sum to `estimatedCostSoFar`, recorded points from cycle start to `now`, projected points to cycle end, `usesSolar: true`, `isIncompleteAttribution: false`, `isCompleteHistory: true`, `bestShift: null`, `solarAttribution: null`, `siteId: 'sample'`, `siteName: 'Sample home'`. Model the shape on `makeModel` in `src/components/site/bill/EstimatedBillView.test.tsx`.

- [ ] **Step 1: Write failing tests:**

```ts
const now = new Date('2026-12-18T18:00:00Z');
const m = buildSampleBillModel(now);
it('cycle contains now', () => {
    expect(Date.parse(m.cycleStart)).toBeLessThan(now.getTime());
    expect(Date.parse(m.cycleEnd)).toBeGreaterThan(now.getTime());
});
it('period costs add up', () => {
    const sum = m.periodsSoFar.reduce((a, p) => a + (p.cost ?? 0), 0);
    expect(sum).toBeCloseTo(m.estimatedCostSoFar ?? NaN, 2);
});
it('renders as a complete bill', () => {
    expect(m.isIncompleteAttribution).toBe(false);
    expect(m.recordedPoints.length).toBeGreaterThan(0);
    expect(m.projectedPoints.length).toBeGreaterThan(0);
});
```
Add to `page.test.tsx`: page markup contains the formatted `estimatedCostSoFar` and not `estimated-bill-v2`.

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement the builder; in the page render `<BillEstimateHeaderCard model={m} />` and `<BillOutlookLanesCard model={m} />` with `m = buildSampleBillModel(new Date())`, inside a container with `aria-label="Sample estimated bill"` and a caption "Sample numbers. Your bill page shows your own." Delete the PNG after `grep` confirms no other use.
- [ ] **Step 4:** Tests pass.
- [ ] **Step 5:** Commit `feat(web): live sample bill on the About page`.

### Task 3: Copy, feature list, glossary removal, verification

**Files:**
- Modify: `cmd/next-app/src/app/about/page.tsx`
- Test: `cmd/next-app/src/app/about/page.test.tsx`

- [ ] **Step 1: Failing tests:**

```tsx
it('lists the current features', () => {
    for (const s of ['Smart Shift', 'Battery Saver', 'Your bill, so far', 'Savings and payback', 'Solar health'])
        expect(html).toContain(s);
});
it('links the apps', () => {
    for (const href of ['/ios', '/trmnl', '/mcp']) expect(html).toContain(`href="${href}"`);
});
it('has no glossary', () => { expect(html).not.toContain('Glossary'); });
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Rewrite copy per spec §1 and §3: intro paragraph; feature bullets — Smart Shift (cheapest time to start a job, including planning EV charging around your calendar), Battery Saver (first mention says it saves your Powerwall charge), Your bill, so far, Savings and payback (saved since install, priced under the rate plan you had each day — rate plans appear only here), Solar health and forecasts; one closing line linking iPhone and iPad app (widgets, Live Activities), TRMNL and AI apps, each `Link` with `tabIndex={0}`. Remove `GLOSSARY` and its section; introduce "energy arbitrage" in the rate-plan prose.
- [ ] **Step 4:** Tests pass; then `npm run lint && npm run typecheck && npm test -- --run && npm run build` all pass.
- [ ] **Step 5: Visual check:** `npm run dev:agent`, screenshot `/about` at 375px and 1280px in light and dark; confirm Review Focus items 1–2.
- [ ] **Step 6:** Commit `feat(web): refresh About page copy and features`; push branch, open draft PR.

### Task 4: Login hero, day and evening

**Files:**
- Create: `cmd/next-app/public/home/hero-midday.png`, `hero-evening.png` (21:9, from the scratchpad `arbitrage/frames/` folder after approval; compress)
- Modify: `cmd/next-app/src/app/page.tsx` (login branch: `heroCommon` width/height to the new pixel size, light `src` → `/home/hero-midday.png`, dark `<source>` → `/home/hero-evening.png`, alt → "A home with solar and a Powerwall, by day and by evening"; add one line under the image in HTML: "Time your heavy energy use for when grid power is cheapest, and save your battery for when rates spike.")
- Delete: `cmd/next-app/public/login-summary-v2.png`, `login-summary-dark-v2.png` (after `grep` shows no other use)
- Test: `cmd/next-app/src/app/page.test.tsx`

- [ ] **Step 1: Failing test** in `page.test.tsx` (unauthenticated render): markup contains `hero-midday`, `hero-evening` inside `media="(prefers-color-scheme: dark)"`, the sentence above, and not `login-summary`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; keep `loading="eager"` and `fetchPriority="high"`.
- [ ] **Step 4:** Test passes; visual check of `/` logged out in light and dark at 375px and 1280px.
- [ ] **Step 5:** Commit `feat(web): day and evening login hero`.
