# Live Solar Forecast Overlay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Draw today's solar forecast as a dotted amber line on the live page's "Today" chart, extending the chart to forecast sunset.

**Architecture:** A pure helper turns forecast intervals into chart points, an axis end and the kW at now. `TodayEnergyChart` takes an optional `solarForecast` prop and draws it. The live page reads the cached forecast with `getSolarForecastForSite` (never blocking on Open-Meteo) and passes it down through `LiveDetailView`.

**Tech Stack:** Next.js App Router (server components), React, inline SVG, Tailwind, Vitest (`renderToStaticMarkup`).

**Spec:** `docs/superpowers/specs/2026-11-28-live-solar-forecast-overlay-design.md`

All paths below are relative to `cmd/next-app/`. Run commands from there.

## Global Constraints

- Web app only. TRMNL, History and iOS are untouched.
- The live page must never wait on an Open-Meteo fetch: `allowBlockingRefresh: false`, background refresh via `after()`.
- When there is no forecast, the chart output is unchanged from today.
- Axis end = `max(now, lastNonZeroForecastEnd + 30 min)`, capped at the next site midnight.
- Forecast mark: dotted (`strokeDasharray="0 4"`, round caps), lighter solar amber. Battery keeps its `4 4` dashes.
- Attribution text is `OPEN_METEO_ATTRIBUTION` / the result's `attribution` (`'Forecast by Open-Meteo.'`, `https://open-meteo.com/`), rendered as a link under the chart.
- Copy follows `docs/voice-and-terms.md`. Text meets WCAG AA in light and dark (PR #466). Raw links need `tabIndex={0}` (lint rule).
- Before reporting done: `npm run lint`, `npm run typecheck`, `npm test -- --run`, `npm run build` all pass.

## Review Focus

1. **After sunset**: forecast fully in the past → axis ends at `now` (chart = "day so far"), dotted line still drawn behind actual solar, legend kW is `0.0 kW`.
2. **Forecast with no production today** (all zero or empty after clipping) → helper returns `null`, so no line, no legend entry, no attribution, axis = now.
3. **Intervals outside today** (the cache spans yesterday → +3 days) → only today's are drawn, and tomorrow's never push the axis past `dayEnd`.
4. **Forecast peak above the actual peak** (cloudy morning, sunny forecast) → the Y scale includes `peakKw` so the line isn't clipped.
5. **Forecast lookup throws** (DB error) → the live page still renders, without the forecast.

---

### Task 1: Forecast-to-chart helper

**Files:**
- Create: `src/components/site/live/today-chart-forecast.ts`
- Test: `src/components/site/live/today-chart-forecast.test.ts`

**Interfaces:**
- Consumes: `SolarForecastIntervalDTO` from `@/lib/solar-forecast-wasm` (`periodStart`/`periodEnd` UTC epoch **seconds**, `powerKw`).
- Produces:
  ```ts
  export interface TodayForecastPoint { t: number /* epoch ms */; kw: number }
  export interface TodayForecast {
      points: TodayForecastPoint[];
      axisEnd: Date;
      peakKw: number;
      nowKw: number;
  }
  export const FORECAST_TAIL_MS = 30 * 60 * 1000;
  export function buildTodayForecast(
      intervals: SolarForecastIntervalDTO[],
      todayStart: Date, dayEnd: Date, now: Date,
  ): TodayForecast | null;
  ```

Rules:
- Keep intervals with `periodStart >= todayStart` and `periodEnd <= dayEnd`, sorted by start.
- Each interval becomes one point at its midpoint with its `powerKw`.
- Trim leading and trailing zero runs, but keep one zero point on each side so the line meets the baseline at sunrise and sunset.
- `null` when no kept interval has `powerKw > 0`.
- `axisEnd = min(dayEnd, max(now, lastNonZeroInterval.periodEnd + FORECAST_TAIL_MS))`.
- `nowKw` = `powerKw` of the interval containing `now` (`start <= now < end`), else `0`.

- [ ] **Step 1: Write the failing tests** using a fixture of 15-minute intervals over a full UTC day, with zero before 06:00 and after 18:00 and a triangle peaking at 5 kW at 12:00. Let `todayStart = 2026-06-01T00:00Z` and `dayEnd = 2026-06-02T00:00Z`.
  - `returns null when every interval is zero` → `toBeNull()`
  - `returns null for an empty list` → `toBeNull()`
  - `drops intervals outside today`: add intervals on 2026-05-31 and 2026-06-02 with 9 kW. Expect every `point.t` within `[todayStart, dayEnd)` and `peakKw` equal to `5`.
  - `keeps one zero point at each end`: `points[0].kw === 0`, `points[1].kw > 0`, `points.at(-1).kw === 0`, `points.at(-2).kw > 0`, and no other leading or trailing zeros.
  - `extends the axis 30 minutes past the last production` (now = 10:00): `axisEnd` is `18:30Z`, the last non-zero interval end (18:00) plus 30 minutes.
  - `axis ends at now after sunset` (now = 21:00): `axisEnd.getTime() === now.getTime()`, `nowKw === 0`, and points still non-empty.
  - `caps the axis at dayEnd`: production running until 23:45 → `axisEnd` equals `dayEnd`.
  - `nowKw is the interval containing now` (now = 12:05) → the 12:00–12:15 interval's `powerKw`.

- [ ] **Step 2: Run** `npm test -- --run src/components/site/live/today-chart-forecast.test.ts`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement `buildTodayForecast`** to the rules above.

- [ ] **Step 4: Run the same command.** Expected: all PASS.

- [ ] **Step 5: Commit** `feat(web): build today's solar forecast points for the live chart`

---

### Task 2: Draw the forecast in `TodayEnergyChart`

**Files:**
- Modify: `src/components/site/live/TodayEnergyChart.tsx`
- Test: `src/components/site/live/TodayEnergyChart.test.tsx`

**Interfaces:**
- Consumes: `buildTodayForecast`, `TodayForecast` (Task 1).
- Produces (new optional props on `TodayEnergyChartProps`):
  ```ts
  dayEnd?: Date;  // next site midnight; required for the forecast to draw
  solarForecast?: {
      intervals: SolarForecastIntervalDTO[];
      attribution: { label: string; url: string };
  } | null;
  ```

Behavior when `buildTodayForecast(...)` returns non-null (with `solarForecast` and `dayEnd` both given):
- `endTime = forecast.axisEnd`, not `now`. The hour-label loop already breaks at `endTime`.
- `maxKw` includes `forecast.peakKw`.
- Forecast path is drawn **before** the actual solar path so actual sits on top: `fill="none"`, `strokeDasharray="0 4"`, `strokeLinecap="round"`, `strokeWidth={2}`, `vectorEffect="non-scaling-stroke"`, a lighter amber class (e.g. `stroke-amber-400/70 dark:stroke-amber-300/70`; check contrast), and `data-series="solar-forecast"` for tests.
- "Now" marker: when `axisEnd > now`, a vertical `<line data-marker="now">` at `getX(now)` from the top of the plot to the bottom, `stroke-slate-300 dark:stroke-slate-600`, 1px.
- Legend: a fifth `LegendSwatch` labeled `Forecast`, with a dotted swatch (extend `LegendSwatch` with a `dotted` prop rendering `strokeDasharray="0 3"` and round caps) and `kw={forecast.nowKw * 1000}`, since `LegendSwatch` takes watts.
- Under the SVG: `<a href={attribution.url} target="_blank" rel="noopener noreferrer" tabIndex={0} className="text-xs text-gray-500 dark:text-gray-400 hover:underline">{attribution.label}</a>`.
- `aria-label` becomes `"Today's energy chart with solar forecast"`.
- When the helper returns null, or either prop is missing, the output is exactly as before.

- [ ] **Step 1: Write the failing tests.** Reuse the existing row fixture (now = 12:00 local). Add a forecast fixture with intervals from 06:00 to 18:00 local, built from `todayStart`, so it works in any test timezone. Set `dayEnd = todayStart + 24 h`.
  - `draws a dotted forecast line before the solar line`: html contains `data-series="solar-forecast"` and `stroke-dasharray="0 4"`. The index of `solar-forecast` is less than the index of the solar stroke class `stroke-amber-500`.
  - `shows the forecast legend and attribution`: contains `Forecast:` and `Forecast by Open-Meteo.` and `href="https://open-meteo.com/"`.
  - `extends the axis past now with a now marker`: contains `data-marker="now"`, and has more hour labels (count `<text` elements with `text-anchor="middle"`) than the no-forecast render. Don't assert label text: it depends on the test machine's timezone.
  - `scales Y to the forecast peak`: forecast peaking at 9 kW while actuals stay under 1 kW. Expect a y-tick label `10` (`ceil(9 * 1.1)`).
  - `renders unchanged without a forecast`: `renderToStaticMarkup` with `solarForecast={null}` equals the render with the prop omitted, and neither contains `solar-forecast`, `data-marker="now"` or `Open-Meteo`.

- [ ] **Step 2: Run** `npm test -- --run src/components/site/live/TodayEnergyChart.test.tsx`. Expected: the new tests FAIL, the existing ones pass.

- [ ] **Step 3: Implement** the props and behavior above.

- [ ] **Step 4: Run the same command.** Expected: all PASS.

- [ ] **Step 5: Commit** `feat(web): dotted solar forecast on the live Today chart`

---

### Task 3: Feed the forecast from the live page

**Files:**
- Modify: `src/components/site/live/LiveDetailView.tsx` (props + pass-through)
- Modify: `src/app/site/[id]/live/page.tsx`
- Test: `src/components/site/live/LiveDetailView.test.tsx`

**Interfaces:**
- Consumes: `TodayEnergyChartProps['solarForecast']` and `dayEnd` (Task 2). `getSolarForecastForSite` from `@/lib/solar-forecast-service`. `addDaysInSiteTimezone` from `@/lib/date-utils`. `after` from `next/server`.
- Produces: `LiveDetailViewProps` gains `todayEnd?: Date` and `solarForecast?: TodayEnergyChartProps['solarForecast']`, passed to `TodayEnergyChart` as `dayEnd` and `solarForecast`.

- [ ] **Step 1: Write the failing test** in `LiveDetailView.test.tsx`: `passes the solar forecast to the Today chart`. Render with a forecast that is non-zero around `now`, plus `todayEnd = todayStart + 24 h` and enough `todayChartRows` (at least 2) to get past the empty state. Expect html to contain `data-series="solar-forecast"` and `Forecast by Open-Meteo.`.

- [ ] **Step 2: Run** `npm test -- --run src/components/site/live/LiveDetailView.test.tsx`. Expected: the new test FAILS.

- [ ] **Step 3: Add the two props to `LiveDetailView`** and pass them through.

- [ ] **Step 4: Wire the page.** In `page.tsx`, compute `const todayEnd = addDaysInSiteTimezone(todayStart, 1, site.timezone);`. Add a fifth entry to the existing `Promise.all`:
  ```ts
  getSolarForecastForSite(site, {
      now, allowBlockingRefresh: false,
      scheduleBackground: (fn) => { try { after(fn); } catch { /* outside request lifecycle */ } },
  }).catch((error) => { logEvent('warn', 'live.solar-forecast-failed', { siteId: id, error: errorFields(error) }); return { status: 'none' as const }; })
  ```
  Then map `status === 'ready'` to `{ intervals, attribution }`, else `null`. Pass `todayEnd` and `solarForecast` to `LiveDetailView`. `logEvent`/`errorFields` come from `@/lib/observability`.

- [ ] **Step 5: Run** `npm test -- --run src/components/site/live/`. Expected: all PASS.

- [ ] **Step 6: Full verification:** `npm run lint && npm run typecheck && npm test -- --run && npm run build`. Expected: all pass with no new warnings.

- [ ] **Step 7: Commit** `feat(web): show today's solar forecast on the live page`
