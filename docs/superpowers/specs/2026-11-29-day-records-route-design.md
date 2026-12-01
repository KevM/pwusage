# Day records route and the Today chart on iOS

Status: draft for approval · 2026-11-29

## Why

On the iOS Home screen, "Today so far" is four kWh tiles. You can't see *when* things happened. The
owner wants a chart for two everyday questions:

- **Did a load kick in?** An EV charge block, the furnace cycling every so often. You spot these by
  eye on 5-minute readings, not with load detection. Load detection (NILM) is out of scope because
  5-minute readings are too coarse for it to be reliable.
- **How is solar doing against the forecast, and how much of our usage is it covering?**

Past-day charts come later and should cost little extra work.

The bigger aim behind this piece: **drop the one-off routes and keep a bare minimum of shared routes
that both apps use.** Today the web reads the database directly in server pages, iOS has five
`/api/mobile/*` routes, `/api/site-live-data` mixes everything together, and History has its own
`/analysis` route. This piece adds the first shared route, and later pieces move the rest onto
shared routes (see *Order of work*).

## Goals

- One route returns any day's 5-minute readings plus that day's totals, for one or more days, to
  both apps.
- iOS Home gets a small chart preview in the Today card. Tapping it opens a full day screen with a
  larger chart, touch-and-drag readout, and the solar forecast.
- The day screen is built around a date, so past days only need previous/next arrows and that same
  route.
- The web Today chart reads its readings through the same shared server function, at 5-minute
  resolution. Today the web uses 15-minute buckets.
- Past days download once. Today re-downloads only when new readings land.

## Non-goals

- Load detection, or any event markers on the chart.
- A forecast line on past days. The server only keeps the current forecast. iOS keeps its own
  forecast history for correction, which might be reused later, but not in this piece.
- Moving web History (`/analysis`) onto the new route. That's a later piece, once NILM is dropped or
  made optional.
- Retiring `site-live-data` or the `mobile/*` routes (later pieces).
- Widgets, Live Activities, TRMNL.

## Anti-goals (a failure even if it works)

- **A route only the phone uses.** The route lives under `/api/site/[id]/` and is meant for every
  client.
- **Tying the API to the storage format.** Clients never see `EnergyDayArchive` bytes, codecs or
  format versions. Storage must stay free to change.
- **A chart that refreshes or downloads more than Home already does,** or that adds noticeable
  Supabase egress.
- **Smoothing away furnace cycles** with 15-minute averages.

## Constraints

- Vercel Hobby limits functions to 60 seconds. Older days may sit in R2
  (`lib/history-archive`), so reads are capped per request.
- Supabase's 500 MB quota is shared between Prod and Dev. Egress matters (see the cron egress budget
  practice).
- The client contract lives on both sides: a TypeScript contract in `cmd/next-app/src/lib/` and a
  Swift mirror in `PWUsageCore/SharedModels/`, changed together in the same PR (root `AGENTS.md`).
- iOS is in beta, so there are no old builds to stay compatible with.
- iOS CI: `swiftformat --lint` plus `swiftlint --strict`, with zero compiler warnings.
- On-screen wording follows `docs/voice-and-terms.md`.

## Approaches considered

1. **Reuse `/api/site/[id]/analysis`.** It already returns a day of readings and uses the same cookie
   auth. Rejected: it runs load detection on every call, may pull from Tesla before answering,
   returns events, rate names and an audit block, has no revision, and its shape belongs to the web
   History page.
2. **Add readings to the live response.** Rejected: it adds about 288 × 4 values to every Home
   refresh whether or not the chart is open, and does nothing for past days.
3. **A dedicated mobile day route.** Rejected by the owner as bespoke.
4. **A general day records route that returns the stored compressed bytes.** This is the smallest
   download, but every client would have to decode storage format 2.
5. **Chosen: a general day records route that decodes on the server into compact column arrays,
   with normal HTTP compression.** It's about 1.5–2× option 4's bytes, still a few KB per day.
   Storage stays private, both apps read plain JSON, and iOS needs no decompression code.

How the chart fits into the iOS app, also chosen: **a small preview on Home that taps through to a
day screen**, rather than a full chart inline on Home. A chart small enough for Home is too short to
read precisely, and past days need their own screen anyway.

### Revision after approval (2026-11-29)

While planning, it turned out that most of option 5 already exists:

- **`GET /api/mobile/solar-history` is already a multi-day route for 5-minute readings.** Despite
  its name, it returns all five series per day as nullable slot arrays (`lib/energy-flow-slots.ts`),
  with `status` and `fetchedAt`. It reads stored day records only, never Tesla. It pages 92 days at a
  time with `nextFrom`, and keeps clients current with a `changedSince` watermark.
- **The phone already stores those readings.** `SolarHistoryStore` syncs them on the device for
  Savings (current billing cycle, plus older days filled in the background). Each time Home loads,
  it checks itself against the server's latest reading (`DashboardCoordinator+Savings.swift`).
  `history.flowDays(scope:from:to:)` returns any stored day.

So, as the owner agreed, this piece **moves that route to `/api/site/[id]/days` and adds what the
design had on top**: per-day totals, `final`, `missing` days, no parameters meaning today, and an
optional `to`. **Clients keep syncing with `changedSince`; there are no per-day revisions and no
`have` parameter.** `fetchedAt` changes on every rewrite, including writes that only change the
status, so it already does the revision's job. The iOS chart reads the phone's existing store, so it
needs no new networking.

## Design

### Route: `GET /api/site/[id]/days`

| Query | Meaning |
| --- | --- |
| *(none)* | Today, in the site's time zone. |
| `from=YYYY-MM-DD` | `from` through today. |
| `from=…&to=…` | Inclusive site-local range. `to` is clamped to today. `to` before `from`, or `to` without `from`, returns 400. |
| `changedSince=ISO-8601` | Only days whose `fetchedAt` is strictly later (unchanged from today's route). |

- **Paging:** at most **92 days** per response, with `nextFrom` (the day after the last one returned)
  when more remain in the range, otherwise `null`. This is the existing route's paging, and it
  replaces the earlier 31-day cap.
- A `from` after today returns no days, without reading anything.
- **Auth:** `verifySiteAccess(id)`, 401 without access, 404 for an unknown site. The route never
  calls Tesla. `Cache-Control: private, no-store, max-age=0` (calendar reads later gained an ETag and
  browser caching; see the app README's "Day records" section).

Response, the existing envelope (version 1) with richer days:

```jsonc
{
  "version": 1, "enabled": true, "timeZone": "America/Chicago", "nextFrom": null,
  "days": [
    {
      "day": "2026-11-29", "dayStart": "2026-11-29T06:00:00.000Z",
      "status": "open",              // open | complete | gapped | empty | missing
      "final": false,                // the server will not rewrite this day on its own
      "fetchedAt": "…" | null,
      "solarWh": [], "loadWh": [], "gridWh": [], "batteryWh": [], "batterySoc": [],  // slot arrays, null = no reading
      "totals": { "solarWh": 0, "loadWh": 0, "importWh": 0, "exportWh": 0, "chargeWh": 0, "dischargeWh": 0 }
    }
  ]
}
```

- **Series** are produced exactly as `flowSlots` does today: 276/288/300 slots, values rounded the same
  way, and off-grid samples dropped. Signs follow the stored columns: grid + import / − export, and
  battery + charge / − discharge (as `rollupDay` counts them).
- **`totals`** are computed from the same decoded samples with `rollupDay`'s rules (import = Σ
  max(grid, 0), export = Σ max(−grid, 0), charge = Σ max(battery, 0), discharge = Σ max(−battery, 0),
  solar = Σ solar, load = Σ load). They equal the sum of the day's `EnergyDaySummary` rows without an
  extra query, which is Claude's call. Totals are rounded to 0.1 Wh. `empty` days have zero totals.
- **`final`**: true for `complete` and `gapped`, and for `empty` only when `getEmptyDays` marks it
  settled. Never true for `open` or `missing`.
- **`missing`** days (no stored record, or a record whose status is null) appear only when
  `changedSince` is absent, one for each date in the returned window that has no record. They carry
  `day`, `dayStart`, `status`, `final: false`, `fetchedAt: null` and no series or totals. With
  `changedSince`, a date that's absent means unchanged.
- The `POST` fill stays at `/api/mobile/solar-history` for now and returns the same day shape.
  Moving it is part of a later piece.

### Server code

- **`lib/day-records.ts`** (new): the day serializer used by both handlers, plus totals, `final` and
  missing-day logic. It's pure and unit-tested.
- **`app/api/site/[id]/days/route.ts`** (new): the `GET` moved from `mobile/solar-history`, along
  with its tests. `mobile/solar-history` keeps only `POST`.
- **Web Today chart** (inline, since it's small): the live page already loads today's 5-minute rows
  for billing (`readLiveTodayHistory` → `getRawEnergyData`, the same day-record reader the route
  uses). The chart plots those rows, not the 15-minute `getBucketedEnergyData` read, which is then
  removed. Billing and totals are unchanged.

### iOS

- **Contract** (`MobileSolarHistoryDay` in `PWUsageCore`, kept under its current name in this piece):
  adds `Status.missing`, `final`, and `totals: DayEnergyTotals?`. Series may be absent only on
  `missing` days, and slot-count validation skips them.
- **API:** `fetchSolarHistory` calls `/api/site/{id}/days` (same query). Fill is unchanged.
- **Store:** sync never stores `missing` days, so backfill keeps retrying them, as it does now for
  absent days.
- **`DayEnergyTotals.sum(_ day: EnergyFlowDay)`** in `PWUsageCore` applies the server's totals rules
  to stored slots. The chart shows these, because days stored before this change have no server
  totals.
- **Coordinator:** publishes today's `EnergyFlowDay` from the store. It refreshes after every flow
  sync, on site change, and when the day screen opens (which also runs the existing "behind the
  server?" sync check).
- **Home preview:** a short chart (solar and usage) in the Today card under the tiles, with a
  chevron. Tapping it pushes the day screen. It hides when today has no stored readings.
- **Day screen** (`Views/Day/`, Swift Charts):
  - Lines for solar, usage, grid and battery.
  - Usage covered by solar shaded (min(solar, usage) per slot).
  - The solar forecast dotted from `solarForecastPublication` (today only), with a "now" rule. The
    axis runs to the later of now and the last forecast interval with power above 0, otherwise to now.
  - Touch-and-drag readout.
  - The day's totals.
  - Previous/next arrows are built but hidden.
- kW = Wh per 5 minutes × 12. Gaps (null) break the lines.
- Demo mode gets a fixture day, so previews and screenshots work.

## Order of work (separate PRs)

1. **This piece:** `/api/site/[id]/days` with totals, `final` and `missing`; the web Today chart at
   5 minutes; the iOS Home preview and day screen for today.
2. Past days on iOS: turn on the arrows and add a date picker (data is already on the phone).
3. Delete dead routes (`/api/dashboard-data`, `/api/import`) once their callers are confirmed as zero.
4. Move web History onto `days` (NILM dropped or optional). Move the fill `POST` beside `days`. Rename
   `MobileSolarHistory*` and drop `enabled`.
5. Split `site-live-data` and the remaining `mobile/*` routes into a few shared resources (live
   power, bill, Smart Shift), moving both apps together.

## Left to the builder

- Swift Charts styling, the preview's height, and accessibility labels (follow `BillOutlookChart`).
- Exact colors (match the web energy colors in spirit, use iOS theming).
