# Task 1 report: reauthentication reason and status endpoint

## Red/green evidence

- Red: `npm exec --yes --package=node@24 -c 'npm test -- --run src/lib/reauth.test.ts src/app/api/auth/status'` failed before implementation because the `reauth` and status route modules were missing.
- Green: same command passed, 2 test files and 10 tests.
- `npm exec --yes --package=node@24 -c 'npm run lint'` passed.
- `npm exec --yes --package=node@24 -c 'npm run typecheck'` passed.
- `npm exec --yes --package=node@24 -c 'npm run build'` passed.

## Files

- Added `src/lib/reauth-reason.ts` and `src/lib/reauth.ts` for the shared reason type and resolver.
- Added `src/lib/reauth.test.ts` covering cookie absence, expired DB session, missing Tesla refresh token, reconnect-required state, usable connection and the optional Tesla bypass.
- Added `src/app/api/auth/status/route.ts` and route tests covering 204, 401 and 409 responses with private no-store caching.
- Updated `src/lib/user-repo.ts` with a Tesla metadata-only query. It returns refresh-token presence as a boolean and does not select or decrypt token material.

## Concerns

- No known concerns. The status endpoint uses the current cookie and `getCurrentUser()` validation, and route responses retain `observeRoute` request logging.
