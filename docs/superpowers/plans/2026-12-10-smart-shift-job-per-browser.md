# Smart Shift Job per Browser Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Switching jobs on the web changes only that browser.

**Architecture:** The browser writes its pick to a cookie per home. The server reads it, so the first render already shows the right job. Nothing writes the home's stored selection any more, and nothing reads it to decide what to show.

**Tech Stack:** Next.js App Router, TypeScript, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-10-smart-shift-shared-page-design.md`, section "Who a switch affects" (PR 0).

## Global Constraints

- Fallback when there is no pick, or the picked job is gone: the first job in the home's order.
- Keep the `selectedId` request and the database columns. No migration.
- No `any`. Read `cmd/next-app/AGENTS.md` first.
- Run from `cmd/next-app`: `npm run lint`, `npm run typecheck`, `npm test -- --run <files>`. Never read or print `.env` files.
- Commit with `git -c commit.gpgsign=false commit`.

## Review Focus

- A cookie naming a deleted job, or holding a malformed value: the page shows the first job and doesn't error.
- A background refresh after switching: the page stays on the switched job.
- Two homes in one browser: each keeps its own pick.

---

### Task 1: Remember the pick in a cookie

**Files:**
- Create: `src/lib/smart-shift-job-pick.ts`, `src/lib/smart-shift-job-pick.test.ts`
- Modify: `src/lib/smart-shift-service.ts` (options and line 104), `src/app/site/[id]/page.tsx`, `src/app/api/site/[id]/smart-shift/route.ts`, `src/app/api/site/[id]/jobs/[jobId]/route.ts`, `src/components/site/smart-shift/SmartShiftView.tsx`
- Test: existing tests beside each

**Interfaces (produces):**

```ts
export function smartShiftJobCookieName(siteId: string): string; // `smart_shift_job_${siteId}` with characters outside [A-Za-z0-9_-] percent-encoded
export function parseSmartShiftJobPick(raw: string | undefined): string | null; // decodes; null when empty, over 128 characters or undecodable
export function rememberSmartShiftJob(siteId: string, jobId: string): void; // client only
export function pickSmartShiftJob(jobs: readonly { id: string }[], pick: string | null | undefined): string | null;
```

`evaluateSmartShiftForSite` options gain `jobPick?: string | null`.

- [ ] **Step 1: Failing unit tests**

```ts
expect(pickSmartShiftJob([{ id: 'a' }, { id: 'b' }], 'b')).toBe('b');
expect(pickSmartShiftJob([{ id: 'a' }, { id: 'b' }], 'gone')).toBe('a');
expect(pickSmartShiftJob([{ id: 'a' }], null)).toBe('a');
expect(pickSmartShiftJob([], 'a')).toBeNull();
expect(parseSmartShiftJobPick('%E0%A4%A')).toBeNull();
expect(parseSmartShiftJobPick(undefined)).toBeNull();
expect(smartShiftJobCookieName('1')).not.toBe(smartShiftJobCookieName('2'));
```

In happy-dom: `rememberSmartShiftJob('s1', 'job b')`, then parsing that cookie's value gives `'job b'`. It must not throw when `document.cookie` throws.

- [ ] **Step 2:** Run them; expect failure because the module is missing.
- [ ] **Step 3:** Implement. Cookie attributes: `Path=/; Max-Age=31536000; SameSite=Lax`, plus `Secure` when `location.protocol === 'https:'`.
- [ ] **Step 4: Failing service and route tests.** With jobs `a` (first) and `b` (`isSelected: true`): no pick gives `selectedJobId === 'a'`; `jobPick: 'b'` gives `'b'`; `jobPick: 'gone'` gives `'a'`. The page passes the cookie's value as `jobPick`. `GET /smart-shift` uses `?jobId=` first, then the cookie. The car PATCH route passes its `jobId`.
- [ ] **Step 5:** Implement. `selectedJobId = pickSmartShiftJob(jobs, options.jobPick)`.
- [ ] **Step 6: Failing view test.** Clicking another job sends no request containing `selectedId`, sets the cookie, and shows the new job. With no cached evaluation it still fetches `smart-shift?jobId=`.
- [ ] **Step 7:** In `handleSelectJob`, call `rememberSmartShiftJob` and remove the PATCH. Search for any other sender of `selectedId` in `src/components` and treat it the same way.
- [ ] **Step 8:** Run the touched tests, lint and typecheck; all pass. Commit `feat(smart-shift): remember the selected job per browser`.

### Task 2: Charge detection stops using the home's selection

**Files:**
- Modify: `src/lib/ev-calendar/ev-charge-detection.ts:214-217`, `TODO.md` (repo root, the "Per-user selection" entry)
- Test: `src/lib/ev-calendar/ev-charge-detection.test.ts`

- [ ] **Step 1: Failing test.** Two eligible cars, where the second has `isSelected: true, isLastEv: true` and the first has both false: the prompt's `vehicleJobId` is the car with the lower `sortOrder`, and `candidates` still holds both cars in `sortOrder`.
- [ ] **Step 2:** Run; expect the second car to be chosen.
- [ ] **Step 3:** Choose the primary car and order the candidates by `sortOrder`, whatever order the input is in.
- [ ] **Step 4:** Replace the TODO entry with: "**Drop the home's stored selection:** phones and browsers remember their own job (2026-12-10). Remove `is_selected`, `is_last_ev` and the `selectedId` request once no TestFlight build sends it."
- [ ] **Step 5:** Run `npm run lint && npm run typecheck && npm test -- --run`; all pass. Commit `fix(ev-calendar): order charge candidates by the home's job order`.
