# Task 2 report: `SignInRequired`

## Red

Ran from `cmd/next-app`:

```sh
npm exec --yes --package=node@24 -c 'npm test -- --run src/components/auth'
```

The suite failed because `./SignInRequired` did not exist, as expected before implementation.

## Green

Added `SignInRequired.tsx` as a server- and client-renderable component with no hooks or client directive. It renders the exact Global Constraints title/body for each `ReauthReason`, places `data-sign-in-required` on the outer `PageShell`, uses an `h1`, encodes `callbackPath` into the login link, and includes a POST `/logout` form. The primary and secondary controls use the shared `ui/Button` and have accessible names.

Added static-render tests for all three reason messages and marker, callback encoding, sign-in text, and logout action/method and submit control.

## Verification

- `npm exec --yes --package=node@24 -c 'npm test -- --run src/components/auth'` — PASS, 4 tests.
- `npm exec --yes --package=node@24 -c 'npm test -- --run src/app/contrast.test.ts src/components/keyboard-access.test.tsx'` — PASS, 53 tests.
- `npm exec --yes --package=node@24 -c 'npm run typecheck'` — PASS.
- `npm exec --yes --package=node@24 -c 'npm run lint'` — PASS.
- Combined targeted run of auth, contrast, and keyboard tests — PASS, 57 tests.

## Change evidence

Only `src/components/auth/SignInRequired.tsx`, `src/components/auth/SignInRequired.test.tsx`, and this report were added. No known concerns.
