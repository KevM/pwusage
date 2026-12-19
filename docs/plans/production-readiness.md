# Grid Squirrel production readiness

Started 2026-12-18. Keep public registration limited until the release owner records a go decision. This is a proposed release process, not a change to production.

The maintainer coordinates release, engineering owns safeguards, operations owns drills and support owns customer response. One person can cover several roles. Before the pilot, record the primary and backup responders and their contact routes privately. For each completed item add a date and sanitized evidence such as a test, PR or drill result. Keep account identifiers, provider settings and incident records private.

## Baseline reviewed on December 18

- [x] Check monitoring inventory. Axiom returned three combined monitors covering service failures, account health and cron/email capacity. The [monitor guide](../operations/observability.md) and [cutover checklist](../../TODO.md#domain-move-piece-4b-2026-12-15) track the rules and remaining production checks. See the Battery Saver drill below.
- [x] Identify recovery paths. [Sign out everywhere and Tesla disconnect](../../Authentication.md) have distinct effects. [Database backups](../database-backups.md) include restore rehearsal evidence.
- [x] Document [incident and support procedures](../operations/incident-response.md), add [private reporting instructions](../../.github/SECURITY.md) and warn users on both public issue forms.

## Before opening the pilot

### 1. Powerwall controls and detection · Engineering

- [x] 2026-12-18. Gate new starts on the shared web and iOS route. [Local PostgreSQL and mocked command tests](../battery-hold-monitor-operations.md#pause-new-battery-saver-starts) cover pause, resume, in-flight starts and manual and scheduled recovery.
- [ ] Verify the Battery Saver pause in signed-in web and iOS clients, including stop and restoration, alert delivery and rollback compatibility. The beta drill below covered the start gate and watchdog query.
- [x] 2026-12-18. Implement the [independent restoration check](../operations/observability.md#battery-saver-restoration-watchdog). Disposable PostgreSQL covered missed checks, overdue deadlines, uncertain attempts and recovery. Axiom dry runs covered healthy, overdue, failed, missing and recovered samples.
- [x] 2026-12-18. Deployed [PR #660](https://github.com/KevM/pwusage/pull/660) and activated the watchdog in **Service failures** after verifying production samples.
- [x] 2026-12-18. [Controlled drill](../operations/observability.md#controlled-alert-and-recovery-drill) in Service failures. All times UTC. The synthetic group opened at 23:43:22 and Axiom recorded the trigger at 23:43:27. The recipient confirmed it arrived. The group cleared at 23:48:22 and Axiom recorded the recovery notification at 23:48:36. Restored the original configuration and verified a clean watchdog run without the drill group at 23:53:22. No Powerwall commands or changes to customer data.
- [x] 2026-12-18. The recipient confirmed that the “Resolved: pwusage - Service failures” recovery email also reached the inbox.
- [ ] In staging simulate a missed run, repeated failures, lost authorization and an uncertain write. Verify an overdue hold pages a responder, an empty queue stays quiet, recovery clears the alert and a failed checker is detectable.
- [x] 2026-12-18. Implement [delayed Tesla reserve verification](../battery-hold-monitor-operations.md#verify-the-reported-reserve). Simulate failures and overrides with disposable PostgreSQL and mocked Tesla reads. Dry-run the two proposed Axiom rules.
- [x] Deployed [PR #661](https://github.com/KevM/pwusage/pull/661) and activated both [reserve alerts](../operations/observability.md#reserve-verification-alerts) inside Service failures.
- [ ] Verify a real reserve readback. Review the initial command threshold after the pilot.
- [x] 2026-12-18. Implement [audited emergency controls](../operations/incident-response.md#emergency-controls) for rate plan writes, registration, AI, billing integrations, TRMNL and calendar sync. Local route and PostgreSQL tests cover isolation, stale changes, registration and recovery.
- [x] 2026-12-19 UTC. [PR #662](https://github.com/KevM/pwusage/pull/662) shipped with [backup, migration and deployment](https://github.com/KevM/pwusage/actions/runs/50424586937). Activated the control read failure rule inside Service failures and verified the saved configuration.
- [x] 2026-12-19 UTC. Rehearsed all seven pauses and recoveries on the marked Dev database. See [beta drill results](#beta-emergency-control-drill).
- [ ] Verify the signed-in admin UI, successful authorized requests, revocation during pauses, in-flight work and rollback builds.

#### Beta emergency control drill

Beta served commit `8925129c`. The operator used the application control service against the verified Dev project. Each change affected just one switch. Each resume restored the baseline. A separate database read confirmed revision 14, seven pause/resume pairs and all switches unpaused. No production writes or Tesla commands.

| Check | Paused | Before and after |
| --- | --- | --- |
| Billing API and MCP on beta | Both returned 503 in their respective pauses | Unauthenticated requests returned 401 |
| TRMNL webhook on beta | 503 | Empty payload returned 400 |
| Registration on Dev | Database rejected insert with `GS001` | Synthetic insert succeeded and was rolled back |
| Battery Saver | Start returned `starts_paused`. Watchdog query still worked. | Reached simulated claim |
| Tesla rate plan | Sync returned unavailable before client lookup | Reached simulated client lookup |
| Calendar sync | Forced sync returned paused | Synthetic site returned no subscriptions |

The last three probes ran the matching application code locally against Dev. For future drills, verify the project and `pwusage_env.environment` marker before any write. The local `.env.dev` file pointed to production during this drill. The marker check stopped the attempt before any write and the file was subsequently corrected.

### 2. Security and continuity · Engineering and operations

- [ ] Review changes since the [May audit](../../Security.md) against applicable OWASP ASVS Level 2 controls. Cover account linking, recovery, passkeys, domain migration, revoked sessions, mobile storage, shared homes, admin access, Tesla writes, calendars, AI grants, TRMNL and log redaction. Keep findings private, retest fixes and record independent review scope.
- [x] 2026-12-19 UTC. Separated Vercel database and app origin scopes. Verified a fresh Development pull selected local Supabase and localhost. Verified [application isolation](../dev-database-copy.md#application-connections) locally against marked Dev and an unmarked disposable PostgreSQL database.
- [ ] Deploy the pool guard, verify Preview and Production health and check the next scheduled Resend contact sync. Review rotation of previously shared database credentials and update older local checkouts.
- [x] 2026-12-19 UTC. Separated Vercel authentication key scopes and active local files. Added [key isolation](../../Authentication.md#authentication-key-isolation) tests for sessions, email challenges and OAuth consent.
- [ ] Ship the authentication guard, review old previews and coordinate production key rotation with a sign-in notice. Verify fresh web and iOS sign-in.
- [ ] Verify privileged MFA, least privilege, protected branches, secret scanning, dependency alerts and production isolation across source control, hosting, DNS, database, Tesla, email, Apple and logs. Rehearse recovery without the primary device and rotate a test secret.
- [ ] Assign responders and run the [incident exercises](../operations/incident-response.md#practice-and-close). Verify a second alert route independent of the affected provider.
- [ ] Agree recovery targets. Assess one hour of data loss and four hours to restore against actual point-in-time recovery coverage. Restore into isolation, reconcile deletions, revoked grants and pending commands before enabling jobs, and record elapsed time and data loss.
- [ ] Verify transactional email headroom against expected sign-ins, retries and shared beta usage. Test domain authentication, throttling, quota exhaustion, bounce handling and an independent alert using the [email guide](../operations/email.md).

### 3. Privacy and support · Support and release owner

- [ ] Test inbound mail, assignment and reply from an external account. Confirm private security reporting, enable GitHub private reports where available and publish security.txt once the contact and renewal owner are verified.
- [ ] Rehearse locked-out, duplicate-account, shared-home removal and privacy requests. Verify no support path bypasses ownership checks. Agree staffed response hours before publishing targets.
- [ ] Approve retention by data type, shared-home visibility, deletion exceptions, vendor disclosures, terms and notification obligations for launch regions. Keep disconnected-home expiry disabled pending [policy review](../../TODO.md#tesla-disconnection-and-retention-2026-12-16).
- [ ] Provide a direct iOS deletion entry. Test sole and shared homes, offline caches, calendars, connected apps and active Battery Saver protections. Reconcile App Store disclosures with observed behavior.
- [ ] Establish an independent status page and verify outage and recovery notices for app, sign-in, Tesla, readings, Battery Saver and integrations.

## Cutover and pilot · Release owner

- [ ] Rehearse rollback on beta, including old clients, both domains, email, passkeys and already connected apps. Record the last compatible build and database migration constraints.
- [ ] Execute the [production cutover](../../TODO.md#domain-move-piece-4b-2026-12-15) and [iOS release steps](../../TODO.md#grid-squirrel-rename-step-2-2026-12-13). Confirm real sign-in, external uptime alerts and recovery before inviting a small cohort.
- [ ] Review sign-in success, delivery, overdue holds, stale readings, support backlog, provider limits and cost daily. Pause expansion for an unexplained command, cross-home exposure, broken recovery or widespread sign-in failure. Follow the incident guide.
- [ ] After a week, review thresholds and record date, build, owner, evidence, unresolved risks and go/hold decision here. Require no unresolved critical incidents and successful recovery exercises before expanding.

## Ongoing

- [ ] Add opt-in diagnostics with a preview and redaction tests for credentials, calendar links, location, household details and identifiers.
- [ ] Assign recurring reviews. Check failures and tickets daily, dependencies and costs weekly, access and retention monthly, restore and incident drills quarterly, secret recovery twice yearly and independent security review annually. Verify rollback and security regressions each release.
