# Multi-provider data sources (Enphase and beyond)

Status: **parked** (2026-12-11). Exploration notes and an outline plan, not an approved design.
Pick this up only once a second data source is actually available to us. Until then,
re-architecting for it costs effort and buys nothing.

## Why

PWUsage only serves Tesla energy-site owners. Supporting other brands, Enphase first, would
let more households use it. PWUsage is free and has no revenue, so any provider has to offer
API access at no cost.

## Where things stand

- **Waiting on Enphase.** On 2026-12-11 we emailed `api@enphaseenergy.com` with two questions:
  - Is there free access for open-source or non-commercial apps whose users authorize through OAuth?
  - Is the free plan's limit per app or per authorized system, and can it be raised for free apps?
- **Installer route.** We're exploring Partner access through a local installer (see below).
- **Ruled out:**
  - Paying for any Enphase plan.
  - A white-label "enterprise" product for installers. It was considered and not wanted.

**Trigger to resume:** a provider grants free access that can serve more than a handful of homes.

## What we learned about Enphase (Enlighten API v4, as of 2026-12)

Sources: [developer plans](https://developer-v4.enphase.com/developer-plans),
[installer plans](https://developer-v4.enphase.com/installer-plans),
[release notes](https://developer-v4.enphase.com/docs/release_notes),
[API License Agreement v4](https://enphase.com/api-license-agreement-v4).
Re-check these before acting. Plans and endpoints change.

### Data

- **Resolution.** History defaults to 15-minute intervals. The production, consumption and
  battery telemetry endpoints take `interval_duration` for 5-minute data. Grid import and
  export come from separate endpoints (`energy_import_telemetry`, `energy_export_telemetry`).
- **State of charge.** Only the latest reported value (`last_reported_aggregate_soc`), not a
  history series like Tesla's SOE. This is fine for us: battery provenance is relative-flow
  accounting and doesn't need state of charge (see `DesignDecisions.md`).
- **Request limits.** One request covers at most a week, and history only goes back 2 years.
  That limits backfill to install date and ROI for older systems.
- **Freshness.**
  - Third-party reports say data can lag by about 30 minutes.
  - "Live Status" returns a 30–300 s real-time window and is billed per call on paid plans.
  - `latest_telemetry` is a last-reported snapshot.
  - Streaming needs a paid or Partner plan.

### Control

- **Endpoints.** `PUT /systems/config/{system_id}/battery_settings`, plus `storm_guard`.
  Battery mode is switched through activations, with three modes: savings, full backup,
  self-consumption.
- **Access.** These need the Megawatt plan ($999/mo) or the Partner plan.
- **Unconfirmed.** The writable fields, though the backup reserve is likely
  (`batteryBackupPercentage` in third-party code). Whether rates can be changed after
  commissioning; the Commissioning API mentions "update tariffs".
- **Not found.** A way to push a time-of-use schedule to the battery, like Tesla's
  `setTimeOfUseSettings`, or a grid-charging switch.

### Plans

| Plan | Cost | Limits | Notes |
| --- | --- | --- | --- |
| Watt | Free | 10/min, 1,000/month **per app** | Monitoring only. Covers a handful of homes. |
| Kilowatt | $249/mo | 50/min, 50k/month | Adds streaming |
| Megawatt | $999/mo | 100/min, 300k/month | Adds System Configurations (battery control) |
| Partner | Free up to 10k/month, then $0.005/call | 300/min | Installers with 10+ installs only |

### Partner (installer) route

- The installer creates the app under their own Enlighten account and signs in with a password
  grant. Homeowners don't go through OAuth.
- It covers only "installed and maintained" systems that the installer has identified to Enphase.
- License §2.2(a): the installer can't share credentials with a third party.
  §11.5 lets them hire a contractor to build an app for them.
- License §2.3(a): written consent from the owner (and the occupant, if different) is required
  per system.
- So it serves one installer's customers, run by or for that installer. It's not open sign-up.
  Questions for an installer:
  - Will they hold the app?
  - Will they collect consent?
  - Have they used battery_settings?
  - How many of their customers have batteries?

### Compared with Tesla

The Tesla Fleet API's energy endpoints are free for us. They give 5-minute history, an SOE
series, live status, the backup reserve and pushing rate schedules, with each homeowner
authorizing through OAuth. Enphase's free tier gives monitoring only, at much lower volume.

## Architecture outline (for when we resume)

How the web app is coupled to Tesla today (`cmd/next-app`):

- **Identity is Tesla.** Signing in is Tesla OAuth.
  - `User` holds the Tesla tokens and `tesla_subject`.
  - Access requires valid Tesla auth.
  - See `Authentication.md`.
- **Sites are Tesla sites.**
  - `SiteMember.tesla_energy_site_id`
  - `Site.tesla_connection_user_id`
  - the cross-instance claim pattern
  - about 18 non-test files construct a `TeslaClient`
- **The data layer is mostly brand-neutral already.** Imported history becomes load, solar,
  grid and battery energy (plus optional state of charge). Bills, Smart Shift, the R2 archive
  and solar analysis read that. Only `src/lib/importer/energy-transformer.ts` knows Tesla's format.
- **Some features are Tesla commands, not data:**
  - Battery Saver (`setBackupReserve`)
  - rate push (`setTimeOfUseSettings`)
  - the live power feed

Proposed direction (not yet designed in detail):

1. **Our own sign-in.** Keep the existing session system (`site_auth` JWT, session versions,
   iOS login handoff, the OAuth 2.1 server for MCP and TRMNL). Don't adopt Supabase Auth: it
   would put a second session system beside ours, and we use `pg` directly. Add independent
   sign-in methods. Likely Sign in with Apple and passkeys, with an email link as fallback.
2. **Provider connections.** Move Tesla tokens off `User` into a per-provider connection table
   that sites link to. A home may have more than one, e.g. Tesla gateway plus Enphase micros.
3. **Source interface by capability.** Each provider declares what it can do: history import,
   live status, battery reserve control, rate push. The UI and crons gate on those capabilities.
   Battery Saver and rate push stay Tesla-only unless another provider offers an equivalent.
4. **Pluggable importer.** Each provider gets its own transformer into the existing energy rows.
   Expect 15-minute data from some providers, so check what assumes 5-minute buckets.
5. **Polling budget.** Providers with tight call limits need sync cadence set per provider.

Read `DesignDecisions.md` before touching the claim pattern, tariff versioning or battery
provenance. Keep the mobile live contract (`mobile-dashboard-contract.ts` ⇄
`MobileLiveContract.swift`) in step if the live feed becomes per provider.
