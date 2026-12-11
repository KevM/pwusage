# iOS Smart Shift Jobs on the server — design

Status: draft for approval · web + iOS · 2026-11-28

## Why

iOS keeps Smart Shift Jobs in UserDefaults (`pwusage.loadProfiles.v1`), one list per device. The web
keeps them per site in Postgres (`SiteLoadProfile`). So Jobs made on the web don't show on iOS, two
phones disagree, and people sharing a home don't see each other's Jobs. After this change, the
server is the only place Jobs live. iOS and the web show the same Jobs, in the same order, with the
same selection, for everyone on the home.

## Goals

- iOS reads and writes Jobs through the existing `/api/site/[id]/jobs` routes for the selected site.
- A Job made on the web shows on iOS for the same site, and the reverse. A second account on a
  shared home sees the same Jobs.
- Car quick-edit still feels instant.
- Demo mode keeps working on fixtures only.

## Non-goals and anti-goals

- **No migration of existing phone Jobs.** iOS is in beta (user call, 2026-11-28). On first launch
  of the new build, the app deletes `pwusage.loadProfiles.v1` without uploading it. Each site shows
  its server Jobs: the six starters get seeded the first time the site's list is read. This
  replaces the brief's "existing Jobs survive the upgrade" requirement.
- No `/api/mobile/...` copy of the Jobs routes.
- No offline write queue.
- No per-user selection. No change to how the web behaves.
- Anti-goal: polling, or a fetch on every render. `listOrSeed` takes a `FOR UPDATE` lock on the
  `Site` row on every read.

## Decisions

### 1. Auth: no change

The iOS app already sends the `site_auth` cookie to `/api/site/[id]/...` routes (tariffs, rate plan
selection). The Jobs routes call `verifySiteAccess`, which reads that cookie. `isCrossOriginRequest`
passes when there is no `Origin` header, and URLSession requests usually send none. iOS POST/PATCH
requests must send `Content-Type: application/json`. Add a route test that covers a JSON request
without an `Origin` header.

### 2. Fields

| Field | iOS `LoadProfile` | Web `SiteLoadProfile` | Action |
| --- | --- | --- | --- |
| id, name, kind, energyKwh, durationHours | yes | yes | none |
| carSettings (capacity, initial/target %, level) | yes | yes | none; both cap at 200 kWh and use the same 5% snap |
| size (custom only) | yes | yes | none |
| actionVerb | yes | yes | none |
| symbol | SF Symbol names (`car.fill`) | template tokens (`car`, `slider`) | **web:** switch `JOB_TEMPLATES` to the iOS SF Symbol names (`car.fill`, `dishwasher.fill`, `washer.fill`, `dryer.fill`, `slider.horizontal.3`). The web doesn't draw glyphs. Prod has 0 rows with a symbol set, so no data fix is needed. |
| name length | no cap | 120 | **iOS:** `ProfileDraft.isValid` enforces 120 (shared constant in core) |
| sortOrder, isSelected, isLastEv, createdAt, updatedAt | separate store fields | per row | iOS decodes them; order = `sortOrder`, selection = the row with `isSelected` |
| car energy derivation | `batteryKwh` | `wallKwh` (Wasm) | the server's value wins. Both forecasters recompute car energy from `carSettings`, so the stored value has no effect. iOS stops computing it before a write. |

Old car capacities above 200 kWh: the local data is discarded, and the server already rejects them.
`LoadProfileStore`'s legacy clamp and v1→v2 rename code are deleted.

### 3. Selection: shared per site

This matches the web today (`isSelected`, `isLastEv` per row), so the web doesn't change. Choosing a
Job on iOS sends `PATCH /jobs {selectedId}`, applied optimistically. Trade-off, accepted: two people
on a home who tap different Jobs change each other's selection.

### 4. Moving existing Jobs: none

See Non-goals. The app removes the legacy key once; there is no tombstone or upload.

### 5. Offline and failure

- **Read cache:** iOS saves the last server list for each site
  (`pwusage.jobsCache.v1.<siteID>`, UserDefaults). It only speeds up first paint and covers offline
  use; it is never the source of truth.
- **When it fetches:** when the Smart Shift tab appears, if the cache is older than 60 s or missing,
  and on pull-to-refresh. Every write response already carries the full `jobs` list, which replaces
  the cache. No timers.
- **Offline or failed fetch with a cache:** show the cached Jobs and a quiet note under the
  selector ("Showing saved jobs. Changes need a connection."). Add, edit, reorder, delete and
  quick-edit stay enabled. A write that fails rolls back and shows the error. A write that gets no
  answer from the server turns the note on too, and it also shows in Manage Jobs and the car sheet.
  The next write or fetch that lands turns it off.
- **Failed fetch without a cache:** an empty state ("Can't load your jobs") with a Retry button.
  Smart Shift doesn't evaluate.
- **Failed write:** the change rolls back to the server-confirmed state, and an alert shows the
  server's message (400s carry readable `error` text), or "Couldn't save. Check your connection and
  try again." 401 follows the app's existing session-expiry path. 404 (the Job was deleted
  elsewhere) refetches.
- Copy follows `docs/voice-and-terms.md` ("job", Smart Shift).

### 6. Fast edits

A pure reducer in `PWUsageCore/LoadTiming` (`JobsSyncState` or similar) holds:

- `confirmed`: the last server list,
- `pending`: an ordered queue of optimistic operations,
- `displayed`: `confirmed` with `pending` applied on top.

Rules (each one covered by core tests):

- Each operation applies to `displayed` right away. Saves go out one at a time across the whole
  list. Sending one at a time per site is simpler than per Job and keeps reorder/select/delete
  correctly ordered.
- Quick-edit on the same Job collapses: a newer quick-edit replaces an unsent one. Each sends
  absolute `quickEditCarCharge {current, target}` values, so only the latest matters.
- A success replaces `confirmed` with the response's `jobs`. The operation leaves `pending`, and
  `displayed` is rebuilt, so a late reply can't overwrite newer taps.
- A failure drops that operation and any queued operations that depend on it (same Job), rebuilds
  `displayed`, and reports the error.
- A fetch result replaces `confirmed` only while nothing is pending.

The app-side store (`@MainActor`, observable) owns the queue runner and transport. The views keep
reading `profiles`, `selectedProfileID` and `lastEVProfileID`. Mutating calls stop throwing
synchronously; they enqueue, and errors come out through a published `lastError`.

## Shape of the change

**Web (PR 1, small):**
- `JOB_TEMPLATES` symbols → SF Symbol names, plus tests.
- A route test for the iOS request shape (JSON body, no `Origin`).
- READMEs/docs as needed. No schema change, no new route.

**iOS (PR 2):**
- Core: `SiteJob` wire model (decodes `SiteLoadProfile`, maps to `LoadProfile`) and request bodies
  matching `CreateJobInput` / `UpdateJobInput` / `{orderedIds}` / `{selectedId}` /
  `{duplicateFromId}`. Plus the sync reducer, the 120-character name cap and the cache record. Pure
  and tested.
- Delete the UserDefaults persistence from `LoadProfileStore`, or replace the store with a
  server-backed one; the builder picks the cleaner path. Delete the legacy key once at launch.
- App: a `MobileSmartShiftJobsAPI` protocol, implemented by `PWUsageAPI` (`makeSiteURL(siteID:,
  suffix: "jobs")`) and by `DemoAPI` (an in-memory list seeded from `LoadProfileDefaults`; never
  touches the network).
- The store is keyed by site: switching sites swaps the list and its cache.
- `LoadTimingView`, `LoadProfilesSheet` and `CarQuickEditSheet` switch to the async/error surface.
  The empty and offline states are added.
- READMEs: `LoadTiming/README.md` and `cmd/ios-app/ARCHITECTURE.md` if the domain table changes.
  Mark the earlier specs' "Jobs stay on-device" lines as superseded.
- `TODO.md` entry for anything deferred.

## Egress

Measured (approximately) from the row shape: about 400 B per Job row, so about 2.5 KB for six
starters. Expected use is a few fetches per user per day on tab open, throttled to 60 s, plus one
list per write. That is well under 1 MB/day across all users. The builder measures the real
`GET /jobs` socket bytes on Dev (as in the cron egress practice) and records the number in the PR.

## Constraints

- TDD on both sides. Web: `npm run lint`, `typecheck`, `test -- --run`, `build`. iOS: `lint.sh`
  clean, zero warnings, `run-core-tests.sh`, `run-tests.sh` (capped with
  `PWUSAGE_TEST_TIMEOUT_SECONDS`).
- Live checks only on the Oakridge site (Dev DB).
- Contract rule: if `SiteJob` changes, keep it in step with `SiteLoadProfile` in the same PR.

## Left to the builder

- Whether `LoadProfileStore` is rewritten in place or replaced.
- The exact names of the reducer operations, and how views show `lastError`.
- The fixture contents for demo mode, as long as they match `LoadProfileDefaults`.
