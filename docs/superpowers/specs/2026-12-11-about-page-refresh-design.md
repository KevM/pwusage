# About page refresh — design

Small change to `cmd/next-app/src/app/about/page.tsx`.

## Intent

The About page's copy follows the voice guide (Nov 2026), but its pictures are dated and its
feature list stops at Smart Shift, Battery Saver and the bill. Keep it a short explainer plus a
feature list; a fuller product tour is a separate page for later.

## Goals

- Replace the energy-arbitrage infographic (emoji faces, a fake Tesla logo, "Save ~$7,650 over
  25 years!", "On-Peak", rates that disagree with the page) with text-free illustrations.
- Replace the stale `estimated-bill-v2.png` screenshot.
- Bring the feature list up to date.

## Non-goals and anti-goals

- No product tour, no glossary. Terms (rate period, Peak, Off-Peak, energy arbitrage) are
  introduced in the prose.
- Rate plans are not a marquee feature; they are what makes Savings and Payback accurate.
- No text, prices, logos or brand marks inside images: labels and rates live in HTML so they stay
  accurate, accessible and themed.
- Never promise a saving (voice guide); dollar figures are a labelled example.

## Approaches considered

- **Arbitrage image.** (a) Text-free illustration, labels in HTML — chosen. (b) Image with short
  labels — rejected: image models garble text, and rate changes would need a new image.
  Generated with Nano Banana via Gemini 4 Neon. Of three candidates (side-by-side, 2×2 story,
  diagonal single scene) the user chose the 2×2 story, split into four frames placed beside the
  scenario copy.
- **Bill visual.** (a) Render the real `EstimatedBillView` with a sample view model — chosen
  (my call, agreed): it stays current as the bill page changes. (b) New screenshot — goes stale
  again. (c) Drop it — weakens the section.

## Design

1. **Intro** — keep the one-paragraph summary, tightened.
2. **Time of Use rate plans** — intro paragraph, then two scenario blocks:
   - *Without a battery*: `grid-midday` + `grid-evening` frames. Midday extra solar goes to the
     grid, credited at about $0.055/kWh; evening power is bought back at Peak, $0.31/kWh.
   - *With a Powerwall*: `battery-midday` + `battery-evening`. Extra solar fills the Powerwall;
     in the evening it runs the house and skips the Peak rate.
   - Example card: 500 kWh/month sold for $27.50 at midday, bought back for $155.00 at Peak —
     $127.50 more than storing it. (Changed from "sell at Peak, buy back Off-Peak" to match the
     frames and the common case.)
   - Frames sit side by side per pair; pairs stack on narrow screens with copy below.
3. **How Powerwall Usage helps** — Smart Shift (including calendar-based EV charging), Battery
   Saver, Your bill, so far, Savings and payback (what the Powerwall and solar have saved since
   install, priced under the rate plan in effect each day), Solar health and forecasts. One line
   linking the iPhone and iPad app (widgets, Live Activities), TRMNL and AI apps (`/ios`,
   `/trmnl`, `/mcp`).
4. **Following your bill** — real bill component with a sample model in place of the screenshot.
5. **Glossary** — removed.

Frames are saved as `public/about/*.png` (4:3, ≥1280×960) with descriptive alt text. Old
`energy-arbitrage.png` and `estimated-bill-v2.png` are deleted if nothing else references them.

## Left to the builder

Exact copy wording within the voice guide, the sample bill model's numbers, image optimisation
(e.g. WebP or `next/image` sizing), and whether the bill sample needs a non-interactive mode.
