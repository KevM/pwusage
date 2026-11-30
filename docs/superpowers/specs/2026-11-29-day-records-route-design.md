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

## Design

### Route: `GET /api/site/[id]/days`

| Query | Meaning |
| --- | --- |
| *(none)* | Today, in the site's time zone. |
| `from=YYYY-MM-DD` | That site-local day. |
| `from=…&to=…` | Inclusive site-local range. At most **31 days**. A reversed or too-long range returns 400. |
| `have=DATE:REV,DATE:REV` | Revisions the client already holds. Days whose revision still matches come back as `notModified` with no readings. |

Auth uses `verifySiteAccess`, the same `site_auth` cookie both apps already send. The route never
calls Tesla. It reads only what's stored, so it's fast and costs nothing.

Response, version 1:

```jsonc
{
  "version": 1,
  "siteId": "…",
  "timeZone": "America/Chicago",
  "intervalMinutes": 5,
  "days": [
    {
      "date": "2026-11-29",
      "revision": "…",            // opaque; see "Revisions and finality"
      "status": "open",           // open | complete | gapped | empty | missing | notModified
      "final": false,             // true = the server will not rewrite this day on its own
      "start": "2026-11-29T06:00:00Z",
      "slots": 288,               // 276/300 on DST days
      "series": {                 // one value per slot, Wh in that 5-minute interval; null = no reading
        "solar":   [0, 0, …],
        "load":    […],
        "grid":    […],           // + import, − export
        "battery": […],           // + discharge, − charge
        "soc":     […]            // percent, may be null
      },
      "totals": {                 // from EnergyDaySummary, summed across rate periods
        "solarWh": 0, "loadWh": 0,
        "importWh": 0, "exportWh": 0,
        "chargeWh": 0, "dischargeWh": 0
      }
    }
  ]
}
```

- **Values are whole Wh per slot,** placed on a fixed 5-minute grid. Readings that don't land on a
  slot boundary (archive axis `offsets`) go into the slot they fall in. An empty slot is `null`, so
  gaps draw as breaks, not as zero.
- **Sign conventions match the stored `EnergyData` columns.** The builder checks these against
  `compact-energy.ts` and writes them into the contract file.
- `notModified` days carry only `date`, `revision` and `status`.
- `empty` days (nothing recorded, for example before utility permission to operate) carry
  `revision`, `status` and `slots`, with no series.
- `missing` days have no archive row at all: never fetched, a failed fetch, a future date, or today
  before its first write. They carry `date`, `status` and `final: false` only. Rows whose stored
  status is null are reported as `missing` too.

#### Revisions and finality (builder-check calls, settled by Claude)

- **The route's revision is `md5(stored revision : status : fetched_at)`, not the stored `revision`
  alone.** Writes that only change the status (open → complete/gapped) keep the stored revision
  (`compact-history-store.ts:478`), and `readMobileHistoryRevision` folds status in for the same
  reason.
- **`final` is decided on the server.** It's true for `complete`/`gapped` days, and for `empty` days
  only once they're outside the gap-heal window (the same rule as `getSettledEmptyDays`). It's never
  true for `open` or `missing`. Clients treat `final` days as settled and never treat `empty` as
  settled on their own.
- **When the phone checks again:** it sends `have` for every cached day in view, both when the day
  screen opens and when the Home preview appears with a changed or absent live `historyRevision`. A
  `have` check that finds nothing changed costs a few bytes per day, so this beats tying freshness to
  `historyRevision`. That covers only the billing cycle plus 2 days, is sometimes left out, and also
  changes with bill configuration. Later gap-heal rewrites of old days are picked up the next time
  that day is viewed.
- The route sets `Cache-Control: private, no-store`. Caching happens through `have`, not HTTP
  caches.

### Server code

- **`lib/day-records.ts`** (new, the shared function): `readDayRecords(siteId, timezone, fromDate,
  toDate, have?)` loads the archive rows and summaries for the range through `CompactHistoryStore`
  (including R2 payloads via the existing payload resolver), decodes them with `decodeDaySamples`,
  and builds the response days. It's pure apart from the store, and fully unit-tested.
- **`lib/day-records-contract.ts`** (new): the response types plus a builder. This is the TypeScript
  half of the contract.
- **`app/api/site/[id]/days/route.ts`** (new): parses the query, checks auth, calls
  `readDayRecords`, and returns JSON, wrapped in `observeRoute` and `withRequestContext` like the
  other routes.
- **Web Today chart (inline if small, otherwise a follow-up PR; owner's call 2026-11-29):** `live/page.tsx` and `readLiveTodayHistory` get the chart's readings from
  `readDayRecords` (today), not from `getBucketedEnergyData`. `TodayEnergyChart` takes the column
  form and plots 5-minute readings. Billing and totals reads stay as they are in this piece.

### iOS

- **`PWUsageCore/SharedModels/DayRecords.swift`** (new): `Decodable` mirror of the contract, with
  validation (version, slot count matching the site-local day length, using `SiteLocalDays`, series
  lengths equal to `slots`). Tests decode fixtures shared with the web tests.
- **`PWUsageAPI.fetchDays(siteID:from:to:have:)`**.
- **Day records cache** (app state): it keeps decoded days per site, keyed by date with their
  revision, stored on disk with the same approach the app uses for solar history. It sends `have`
  for any cached days, following *Revisions and finality*. A `have` check that finds nothing changed
  re-downloads nothing, and the app adds no background polling.
- **Home preview:** a short sparkline-style chart (solar and usage) in the Today card under the
  tiles, with a chevron. Tapping it opens the day screen for today. The preview hides when there's no
  data yet.
- **Day screen** (`Views/Day/`), built with Swift Charts:
  - Lines for solar, usage, grid and battery, using the same colors as the web energy colors.
  - The part of usage that solar covered, shaded (min(solar, usage) per slot).
  - The solar forecast as a dotted line from the on-device forecast (today only), with a "now" rule.
  - Touch-and-drag readout: time plus kW for each series at that slot.
  - The day's totals beneath the chart.
  - A header showing the date, with ‹ › arrows *hidden in this piece* (the screen takes any date, so
    turning on past days is the next piece).
- Plotting converts Wh per 5 minutes to average kW (× 12), like the web.
- The demo mode (`PWUsage/Demo`) gets fixture days so screenshots and previews work.

## Order of work (separate PRs)

1. **This piece:** the days route, the shared function, and the iOS Home preview plus day screen for
   today. The web Today chart moves onto it here if that stays small. Otherwise it's 1b.
2. Past days on iOS: the ‹ › arrows and a date picker.
3. Delete dead routes (`/api/dashboard-data`, `/api/import`) once their callers are confirmed as
   zero.
4. Move web History onto `days` (NILM dropped or optional). Fold `mobile/solar-history` into `days`.
5. Split `site-live-data` and the remaining `mobile/*` routes into a few shared resources (live
   power, bill, Smart Shift), moving both apps together.

## Left to the builder

- Exactly which `CompactHistoryStore` read to use, or whether to add a narrow `readDetailRange`.
- Swift Charts styling details, the preview's height, and accessibility labels (follow existing
  `BillOutlookChart` conventions).
- Where the day records cache persists on disk.
- Fixture format for the shared contract tests.
