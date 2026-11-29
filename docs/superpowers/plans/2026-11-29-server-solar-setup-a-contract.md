# Server Solar Setup (PR a: server contract) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the server's solar setup routes ready for iOS: a correct detector version, manual layouts
that keep their ids, a retry-safe upload that never overwrites and starts onboarding, and a
`solar-system` read that iOS can cache with an ETag.

**Architecture:** All changes are in `cmd/next-app`. One new repo method merges a phone's upload into
`SiteSolarLayout` inside a row-locked transaction. One new route
(`POST /api/site/[id]/solar-layout/import`) wraps it. A shared body builder replaces the five copies of
"load onboarding, layout and history, then build the presentation" in the solar routes, and gives
`GET solar-system` its ETag.

**Tech Stack:** Next.js App Router route handlers, `pg`, Vitest (mocked route tests, plus the isolated
PostgreSQL suite `history-onboarding-postgres.test.ts`), `tsx` scripts.

**Spec:** `docs/superpowers/specs/2026-11-28-server-solar-setup-design.md` (sections 1–4, 7 and "PR stack (a)").

## Global Constraints

- TypeScript: no `any`; every parameter and variable typed. Files kebab-case.
- No auth changes: routes use `verifySiteAccess` and `isCrossOriginRequest`; requests with no `Origin` must pass.
- Responses carry `Cache-Control: private, no-store, max-age=0`, except that `solar-system` uses `private, no-cache` so `If-None-Match` revalidation works.
- Migrations only via `npm run db:migration:create <name>`; idempotent; RLS boilerplate is kept.
- Coordinates are rounded by the server (`roundCoord`); the server's values are authoritative.
- Server manual-layout limits are unchanged: 1–10 systems, 1–20 faces, labels up to 80 characters.
- An uploaded result never sets `reveal_owed`.
- Before finishing, from `cmd/next-app`: `npm run lint`, `npm run typecheck`, `npm test -- --run` and `npm run build`, all passing.
- Measurements run only against `DEV_DATABASE_URL` (Dev marker), never Prod.
- Conventional commits ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Draft PR.

## Review Focus

1. **Two members upload at the same moment** with different locations. Expected: exactly one location wins, and both responses return that location. *Test in Task 3* (two concurrent `importSetup` calls).
2. **Upload whose location rounds to the server's but differs before rounding** (e.g. 45.523 vs 45.52). Expected: the result is accepted, because the comparison uses server rounding. *Test in Task 3.*
3. **Upload of a manual layout over a server layout that a web user cleared** (`manual_layout` null, `manual_set_at` set). Expected: not applied. *Test in Task 3.*
4. **Malformed or oversized upload** (11 systems, NaN azimuth, a result with 4 planes or an unknown status). Expected: 400 with nothing written, including no onboarding activation. *Test in Task 4.*
5. **A stale ETag after a location change made on the web.** Expected: the next `GET` with the old `If-None-Match` returns 200 with the new body. *Test in Task 5.*

---

### Task 1: Detector version matches the Wasm build

The Wasm is compiled from PWUsageCore, where `SolarLayoutDetector.version = 2`; the server stamps 1.
Instead of a new Wasm export (which needs a toolchain rebuild of the committed `.wasm`), pin the TS
constant to the Swift source with a parity test, and correct rows already stamped 1. *This replaces the
spec's "new bridge export" wording; update the spec's table row in this task.*

**Files:**
- Modify: `cmd/next-app/src/lib/solar-layout-repo.ts` (`CURRENT_SOLAR_DETECTOR_VERSION = 2`)
- Create: `cmd/next-app/src/lib/solar-detector-version.test.ts`
- Create (via generator): `cmd/next-app/db-migrations/<ts>_solar_layout_detector_version_2.sql`
- Modify: `cmd/next-app/src/lib/history-onboarding-postgres.test.ts` (apply the new migration after the base one)
- Modify: `docs/superpowers/specs/2026-11-28-server-solar-setup-design.md` (detector row)

**Interfaces:**
- Produces: `CURRENT_SOLAR_DETECTOR_VERSION: number` (= 2), used by Task 2's result validation.

- [ ] **Step 1: Write the failing test** `solar-detector-version.test.ts`: it reads
  `../ios-app/Packages/PWUsageCore/Sources/PWUsageCore/SolarLayout/SolarLayoutDetector.swift` (path
  relative to `process.cwd()` = `cmd/next-app`) and matches `/public static let version = (\d+)/`, then
  runs `expect(CURRENT_SOLAR_DETECTOR_VERSION).toBe(Number(match[1]))`.
- [ ] **Step 2: Run** `npm test -- --run src/lib/solar-detector-version.test.ts`. Expected: FAIL (1 vs 2).
- [ ] **Step 3: Set the constant to 2.** Generate the migration with `npm run db:migration:create solar_layout_detector_version_2`; its body is `UPDATE "SiteSolarLayout" SET detector_version = 2 WHERE detector_version = 1;`, which is idempotent.
- [ ] **Step 4: Add a Postgres case** in `history-onboarding-postgres.test.ts`: insert a row with `detector_version = 1`, apply the new migration twice, and expect 2.
- [ ] **Step 5: Run** `npm test -- --run src/lib/solar-detector-version.test.ts src/lib/history-onboarding-postgres.test.ts`. Expected: PASS (the Postgres suite skips without a local socket; run `npm run test:hold:postgres` if one is available).
- [ ] **Step 6: Commit** with `fix(web): stamp solar layouts with the Wasm detector's version`.

### Task 2: Upload validation (manual ids, detected result, upload shape)

**Files:**
- Modify: `cmd/next-app/src/lib/solar-layout-repo.ts`
- Create: `cmd/next-app/src/lib/solar-layout-validation.test.ts`

**Interfaces:**
- Produces:
  - `ManualSolarSystem.id?: string` and `ManualSolarFace.id?: string`: lowercase UUID strings, kept by `validateManualSolarLayout`.
  - `validateDetectedResult(input: unknown): DetectedSolarLayoutDTO`
  - `interface SolarSetupUpload { location?: { latitude: number; longitude: number; source: Exclude<LocationSource, 'estimated'> }; manualLayout?: ManualSolarLayout; result?: { result: DetectedSolarLayoutDTO; detectedAt: Date; detectorVersion: number; resultLatitude: number; resultLongitude: number; resultLocationSource: LocationSource } }`
  - `validateSolarSetupUpload(input: unknown): SolarSetupUpload`, which throws `SolarLayoutValidationError`.

- [ ] **Step 1: Write failing tests** in `solar-layout-validation.test.ts`:
  - `keeps a valid UUID id on systems and faces`: ids round-trip, and an uppercase input is lowercased.
  - `rejects a non-UUID id`: throws.
  - `validateDetectedResult accepts a Wasm detect result fixture`: use the `result` of an existing fixture from `history-onboarding-service.test.ts`, or build one with 2 planes inside bounds.
  - `validateDetectedResult rejects`: status `'unknown'`; 4 planes; azimuth 400; tilt -1; dcKwp 0; `NaN` in `azimuthRange90`; a range that isn't 2 numbers; `historyDays` negative.
  - `validateSolarSetupUpload`:
    - accepts `{}`;
    - rejects a location with source `'estimated'`;
    - rejects `detectorVersion` that isn't an integer;
    - rejects an unparseable `detectedAt`;
    - ignores unknown top-level keys, for forward compatibility.
    - rejects a manual layout with 11 systems.
- [ ] **Step 2: Run** `npm test -- --run src/lib/solar-layout-validation.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** in `solar-layout-repo.ts`. Plane bounds match Swift `SolarLayoutPlane.isValid`: azimuth in [0, 360], tilt in [0, 90], dcKwp > 0, all finite; 0–3 planes, where 1–3 are required when status is `detected`. `detectedAt` arrives as an ISO 8601 string. The UUID regex is `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/` after lowercasing.
- [ ] **Step 4: Run** the same tests plus `src/app/api/site/[id]/solar-layout/manual/route.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(web): validate solar setup uploads and keep manual layout ids`.

### Task 3: `SolarLayoutRepo.importSetup`, the conditional merge

**Files:**
- Modify: `cmd/next-app/src/lib/solar-layout-repo.ts`
- Modify: `cmd/next-app/src/lib/history-onboarding-postgres.test.ts` (new `describe('importSetup')`)

**Interfaces:**
- Consumes: `SolarSetupUpload` and `CURRENT_SOLAR_DETECTOR_VERSION` (Tasks 1–2).
- Produces: `importSetup(siteId: string, upload: SolarSetupUpload, now?: Date): Promise<{ row: SiteSolarLayoutRow; applied: { location: boolean; manualLayout: boolean; result: boolean } }>`

Rules (spec 3), in one transaction on a `pool.connect()` client. Follow `site-repo.ts:208`, and note the
test's `./db` mock must expose `connect`; extend it.

1. `INSERT … ON CONFLICT DO NOTHING` an empty row (status `pending`), then `SELECT … FOR UPDATE`.
2. **Location:** applied iff the server's `latitude IS NULL` and `upload.location` is present. It writes the rounded coordinates, the source and `location_set_at = now`.
3. **Manual layout:** applied iff `manual_layout IS NULL AND manual_set_at IS NULL` and `upload.manualLayout` is present.
4. **Result:** applied iff all of these hold:
   - the upload has a result;
   - the row has no usable result (`result IS NULL OR status <> 'detected'`);
   - the row's location (after step 2) equals `roundCoord(resultLatitude/Longitude)`;
   - `detectorVersion === CURRENT_SOLAR_DETECTOR_VERSION`.

   It writes `result`, `status = result.status`, `detected_at = upload detectedAt`, `attempted_at`, `detector_version` and the `result_*` columns, and **leaves `reveal_owed` unchanged**.
5. `COMMIT`; `ROLLBACK` on any error.

- [ ] **Step 1: Write failing Postgres tests**:
  - `applies everything to an empty site`
  - `server location wins`: the server has 45.52/-122.68, the upload has 40/-100; the location is not applied and the row keeps the server's.
  - `result accepted when its location rounds to the server's` (Review Focus 2): the server has 45.52, the result was made at 45.523.
  - `result rejected for a different location`, `result rejected for detector version 1`, `result not applied over an existing detected result`.
  - `cleared manual layout is not restored` (Review Focus 3).
  - `uploaded result never owes a reveal`: `revealOwed === false`.
  - `retry is a no-op`: the second identical call returns all `applied` false and an unchanged `updatedAt`.
  - `concurrent uploads pick one location` (Review Focus 1): `Promise.all` of two different uploads; both returned rows have the same coordinates, and exactly one has `applied.location` true.
- [ ] **Step 2: Run** `npm run test:hold:postgres` (or the suite with a local socket). Expected: FAIL.
- [ ] **Step 3: Implement `importSetup`.**
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat(web): merge a phone's solar setup without overwriting the server`.

### Task 4: Shared body builder and `POST solar-layout/import`

**Files:**
- Create: `cmd/next-app/src/lib/solar-system-body.ts`
- Create: `cmd/next-app/src/app/api/site/[id]/solar-layout/import/route.ts` and `route.test.ts`
- Modify: the `solar-system`, `solar-layout/location` (PUT and DELETE), `solar-layout/manual` (PUT and DELETE) and `onboarding/step` routes, to use the builder; their existing tests must keep passing unchanged except for mocks.

**Interfaces:**
- Consumes: `importSetup`, `validateSolarSetupUpload`, `HistoryOnboardingRepo.ensureActive(siteId, checkedUntil)`, `reactivateForLocationChange(siteId, { layoutCleared })`.
- Produces:
  - `interface SolarSystemBody { onboarding: SiteHistoryOnboardingRow | null; solarLayout: SiteSolarLayoutRow | null; storedHistory: StoredHistorySummary | null; presentation: SolarSystemPresentation }`
  - `loadSolarSystemBody(site: { id: string; timezone: string; user_id: string; token_owner_id?: string | null }, known?: { onboarding?: SiteHistoryOnboardingRow | null; solarLayout?: SiteSolarLayoutRow | null; userRetryAfter?: Date | null }): Promise<SolarSystemBody>`. A `known` value skips that read.
  - The import route's 200 body is `SolarSystemBody & { applied: { location: boolean; manualLayout: boolean; result: boolean } }`.

Route order: cross-origin check (403), access (401), content type JSON (415), parse (400),
`validateSolarSetupUpload` (400; nothing written), site lookup (404), `importSetup`, then:
- if `applied.location`, `reactivateForLocationChange(siteId, { layoutCleared: false })`;
- then always `ensureActive(siteId, formatSiteDate(now, site.timezone))` when `site.timezone` is set;
- then `loadSolarSystemBody` with the known layout and onboarding.

- [ ] **Step 1: Write failing route tests** (mock style of `location/route.test.ts`):
  - `iOS request shape`: JSON body, **no `Origin` header**, `isCrossOriginRequest` real (not mocked) → 200.
  - `empty body activates onboarding`: `{}` → `ensureActive` called once, `importSetup` called with `{}`.
  - `invalid upload writes nothing` (Review Focus 4): 11 systems → 400; `importSetup` and `ensureActive` not called.
  - `401 without access`, `404 unknown site`, `415 non-JSON`.
  - `applied location reactivates onboarding`; `no applied location does not`.
  - `response includes applied flags and presentation`.
- [ ] **Step 2: Run** `npm test -- --run "src/app/api/site/[id]/solar-layout/import"`. Expected: FAIL.
- [ ] **Step 3: Implement `solar-system-body.ts`, the import route, and switch the five routes to the builder.**
- [ ] **Step 4: Run** `npm test -- --run src/app/api/site src/lib/solar-system-presentation.test.ts`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(web): add the solar setup import route for the iOS upload`.

### Task 5: ETag and 304 on `GET solar-system`

The database work per request is two primary-key rows and one aggregate row, all small, so the ETag is
a hash of the serialized body. It saves the response bytes and the phone's decode work; Task 6 confirms
the database side.

**Files:**
- Modify: `cmd/next-app/src/app/api/site/[id]/solar-system/route.ts`
- Create: `cmd/next-app/src/app/api/site/[id]/solar-system/route.test.ts`
- Modify: `cmd/next-app/src/lib/solar-system-body.ts` (adds `solarSystemEtag(body: SolarSystemBody): string`)

**Interfaces:**
- Produces: `solarSystemEtag(body)` returns `W/"<first 32 hex chars of sha256(JSON.stringify(body))>"`. Responses carry `ETag` and `Cache-Control: private, no-cache`.

Rules:
- `If-None-Match` matching (comma-separated list, weak comparison) → 304 with no body and the same `ETag`.
- `?ackReveal=1` acknowledges before the hash is computed, so the acknowledged body gets a new ETag.
- `presentation` must not embed the current time in a way that changes every request. If `buildSolarSystemPresentation` does (for example, a countdown in its wording), the test below exposes it, and the time-dependent field moves out of the hashed part. Note it in the PR.

- [ ] **Step 1: Write failing tests**:
  - `returns an ETag`
  - `304 when If-None-Match matches`: empty body.
  - `200 with a new ETag after the location changes` (Review Focus 5).
  - `ackReveal changes the ETag`
  - `two reads a minute apart with unchanged rows give the same ETag`: fake timers.
- [ ] **Step 2: Run** `npm test -- --run "src/app/api/site/[id]/solar-system"`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run again.** Expected: PASS.
- [ ] **Step 5: Commit** with `feat(web): let clients revalidate the solar system read with an ETag`.

### Task 6: Measure egress and detection time; record them in the spec

**Files:**
- Create: `cmd/next-app/scripts/measure-solar-system-egress.ts`
- Modify: `docs/superpowers/specs/2026-11-28-server-solar-setup-design.md` (sections 4 and 7: results)

The script uses the guards from `scripts/measure-mobile-egress.ts`: `DEV_DATABASE_URL` required, refuse
`NODE_ENV=production`, `EGRESS_SITE_ID` must equal `--site`. It also refuses unless the Dev marker check
used by `docs/dev-database-copy.md` passes.

- **Egress:** count socket `bytesRead` on a dedicated `pg.Client` around the three reads that
  `loadSolarSystemBody` makes. Run 20 iterations and report the median bytes per request.
- **Monthly estimate:** `bytes × requests` for 90 sites at the spec's cadence. Assume one 15-second
  watch session of 10 minutes per active-onboarding site per day, and 12 foreground reads per site per
  day otherwise. Print both and the total in MB.
- **Detection time:** load the site's stored days through
  `readSolarDaysWithSettledCache({ siteId, timeZone, fromDay: today-365, endDay: today })`, map them as
  `toWasmSamples` does, and time `detectSolarLayoutWasm` (5 runs, report the median). Dev keeps only
  about 45 days per site (`docs/dev-database-copy.md`), so also print the day count and the bytes read.
  Scale linearly to 365 days, or load exported months first with `scripts/load-dev-site-months.sql` for
  a real year.

- [ ] **Step 1: Write the script.**
- [ ] **Step 2: Run** with `EGRESS_SITE_ID=2252268092126997 npx tsx scripts/measure-solar-system-egress.ts --site 2252268092126997` (Harrison). Expected: it prints the median bytes per request, the monthly MB, the detection milliseconds and the day count.
- [ ] **Step 3: Record the numbers in the spec.** If the detection time scaled to a year is over 30 s, add a line confirming upload-not-redetect. If the monthly egress is over 50 MB, lower the foreground cadence in spec section 6.
- [ ] **Step 4: Commit** with `chore(web): measure solar system read egress and detection time`.

### Task 7: Verify, document, open the draft PR

**Files:**
- Modify: `TODO.md` (replace the "Automatic solar forecast" paragraph's on-device statement with a pointer to this spec, and add the PR (b)–(d) entries)
- Modify: `docs/plans/2026-11-02-history-onboarding-design.md` (one line at the top: superseded by server onboarding and this spec)

- [ ] **Step 1: Run**, from `cmd/next-app`: `npm run lint && npm run typecheck && npm test -- --run && npm run build`. Expected: all pass.
- [ ] **Step 2: Update the docs and commit** with `docs: point solar setup docs at the server-owned design`.
- [ ] **Step 3: Push** `feat/server-solar-setup` and open a **draft** PR titled `feat(web): server contract for shared solar setup (1/4)`. The body summarizes Tasks 1–6 and the measurements, and ends with the PR attribution line. Link the PR.
