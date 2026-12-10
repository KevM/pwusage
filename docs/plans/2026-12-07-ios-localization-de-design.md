# iOS German localization — design

Date: 2026-12-07. Branch: `feat/ios-localization-de`.
Decision input: [Tesla Powerwall sales by country](../reports/Tesla%20Powerwall%20sales%20by%20country.md) —
English already covers the US (~300–500k modelled units) and Australia (~100–130k) fleets;
German is the first new language (DACH total-battery market + Powerwall 3P growth), Spanish the
planned fast follow (Puerto Rico VPP fleet).

## Goal

Ship the iOS app (app target, widgets, Live Activity, Battery Saver control, InfoPlist strings)
fully localized to German (`de`), with a catalog/key design that makes Spanish (`es`) a
translation-only follow-up. No behavior or pricing changes.

## Current state (audit, 2026-12-07)

- No `.xcstrings`/`.strings` anywhere; no `knownRegions`/`developmentRegion` in
  `cmd/ios-app/project.yml`; no `defaultLocalization` in `PWUsageCore/Package.swift`.
- Foundations are good: `STRING_CATALOG_GENERATE_SYMBOLS: YES` (project.yml:18), iOS 18 minimum,
  ~430 SwiftUI literal sites (`Text("…")`, `Button`/`Label`/`Toggle`, `accessibilityLabel`) —
  note auto-extraction of these into a catalog is an Xcode IDE behavior (GUI build write-back,
  presupposing `SWIFT_EMIT_LOC_STRINGS = YES` — currently OFF in this project: effective `NO`,
  not set in `project.yml`, verified via `-showBuildSettings` 2026-12-07, so a GUI build today
  may extract nothing),
  verified **not** to occur via CLI builds on 2026-12-07; CLI extraction via `xcstringstool`
  produces a usable-but-noisy key list that needs the cleanup defined in the plan's Task 11 —
  217 `.leading`/`.trailing` uses, 83 `FormatStyle` `.formatted(...)`
  calls, and 3 existing `LocalizedStringResource` titles (widget, controls).
- The gap: 31 `*Presentation*.swift` files in the app target (plus `Shared/BatteryHoldActivityPresentation`,
  `Shared/TodayEnergyPresentation`) return plain `String` — interpolated, sometimes concatenated,
  sometimes hand-pluralized. SwiftUI never extracts those. `PWUsageCore` has zero presentation
  files and stays string-free.
- Three hardcoded `en_US` formatting sites: `DayEnergyPresentation` (kW), `TeslaDivergenceCopy`
  (day), `RatePlanReviewPresentation` (GMT day style). Test scheme pins `en`/`US`
  (project.yml:196–199) because tests compare formatted money/dates.

## Catalog architecture

- **One `Localizable.xcstrings` in `cmd/ios-app/Shared/`**, compiled into both the app and
  widget targets (both already compile `Shared/`). Widget/control/Live Activity strings resolve
  in the extension bundle from the same catalog; app-only keys ride along harmlessly.
- **Per-target `InfoPlist.xcstrings`** — one in `cmd/ios-app/PWUsage/` (app:
  `NSLocationWhenInUseUsageDescription`; the app's `CFBundleDisplayName` is the pwusage brand
  name and stays untranslated) and one in `cmd/ios-app/PWUsageWidgets/` (widget
  `CFBundleDisplayName` "Today's Energy"). They cannot be a single shared catalog: a shared
  `InfoPlist.xcstrings` holds one value per locale, which would apply that locale's
  `CFBundleDisplayName` to **both** bundles and cannot express the app-vs-widget difference.
- `project.yml`: `options.developmentLanguage: en` (XcodeGen has no supported
  `developmentRegion`/`knownRegions` options keys — both are ignored with an "Unknown key"
  warning — XcodeGen 2.49, verified 2026-12-07). XcodeGen derives `knownRegions` from the development language plus the locales
  present in `.xcstrings` catalogs, so `de` enters the generated `knownRegions` automatically
  once German translations land; there is no supported way to force it earlier, and
  placeholder translations are not acceptable. Regenerate the project
  (`run-tests.sh`/`generate.sh` path) and verify the generated pbxproj. Spanish joins
  `knownRegions` the same way in its own follow-up, when its translations land.
- `PWUsageCore`: no catalog. Add a guardrail sentence to its README: user-facing strings must
  not be added to the core package (if that ever changes: `defaultLocalization`, catalog under
  processed resources, `bundle: .module`).

## Key and type strategy

- **SwiftUI literals**: unchanged code. Xcode (IDE GUI builds) auto-extracts English-copy keys
  into the catalog only with `SWIFT_EMIT_LOC_STRINGS = YES` — currently OFF in this project
  (effective `NO`, not set in `project.yml`, verified via `-showBuildSettings` 2026-12-07), so
  a GUI build today may extract nothing; CLI builds do not write extracted keys back (verified
  2026-12-07), so catalog population for CLI-driven tasks follows the plan's Task 11 pre-step
  (copy-first `xcstringstool extract --append` + cleanup). An absent key falls back to the
  literal at runtime, so an initially empty catalog is safe.
- **Presentation layer (returns `String`)**: keep signatures, resolve internally with
  `String(localized:)` using **stable dotted keys** (`domain.surface.meaning`, e.g.
  `bill.savings.fixedPlanTitle`) and the current English copy as `defaultValue`. Existing
  en_US-pinned tests keep passing verbatim. Helpers that already inject `locale`
  (`TodayEnergyPresentation.money(..., locale:)`) keep that pattern; `String(localized:)`
  without an explicit bundle resolves against `Bundle.main`, which is the app bundle in the app
  target and the extension bundle in widgets — both contain the Shared catalog.
- **Whole sentences, never concatenation.** Interpolated values become positional catalog
  placeholders translators can reorder. Counts use catalog plural variants
  (`one`/`other` for de/en/es), replacing manual singular/plural branches.
- **Deferred/system surfaces** carry `LocalizedStringResource`: Live Activity `ContentState`
  text, App Intent / Control Center control titles. Verify `Codable` conformance for
  `ContentState` at build time; fallback is resolving with `String(localized:)` inside the
  extension's views.
- **Generated symbols**: after manual keys exist, convert/opt-in per file
  (`Text(.billSavingsFixedPlanTitle)`), so copy edits don't rename call sites. Symbols are
  internal per module — fine here since each target compiles its own copy of `Shared/`.

## Formatting and layout

- User-facing numbers/dates/money/durations via `FormatStyle`; currency always an explicit
  code from the existing pricing currency parameter (semantics unchanged — this PR does not
  change which currency a site bills in).
- Hardcoded `en_US` decisions, per site: user-facing (`TeslaDivergenceCopy` day) → current
  locale; chart-axis kW (`DayEnergyPresentation`) → current locale (German decimal comma is
  correct for German readers); internal GMT day-key (`RatePlanReviewPresentation`) → stays
  fixed, with a comment saying it is a key, not display copy.
- ISO 8601 / API date parsing untouched (not user-facing).
- Energy/power stay `kW`/`kWh` symbols (SI, same in German). Temperatures via `Measurement`
  FormatStyle where displayed.
- RTL: German is LTR, but chevron images (`chevron.right/left`, Day pagers and disclosure rows)
  get `.flipsForRightToLeftLayoutDirection(true)` where directional, and layouts are audited
  for German-length text (+30–40%) at accessibility Dynamic Type sizes — this doubles as the
  Spanish layout pass.

## German glossary (review gate before translation)

Derived from [`docs/voice-and-terms.md`](../../voice-and-terms.md). Feature names stay English;
concepts translate. **This table is proposed — owner approves/edits before the translation PR.**

| English term | Proposed German | Notes |
|---|---|---|
| Smart Shift | Smart Shift | Proper noun, kept |
| Battery Saver | Battery Saver | Proper noun, kept; first mention explains Powerwall reserve (voice rule) |
| job (noun) | Verbraucher | "Verbraucher starten" reads naturally; alternatives: *Last*, *Aktion* |
| job names (EV charging, dishwasher, laundry) | E-Auto laden, Geschirrspüler, Wäsche | User's own job names untranslated |
| export cushion | Exportpuffer | Billing-cycle kWh that can cover new use |
| import gap | Importlücke | Antonym of export cushion |
| bank / banked / owed (Smart Shift) | Guthaben / gutgeschrieben / geschuldet | "12 kWh Guthaben", "12 kWh geschuldet" |
| rate plan | Tarifplan | Voice doc bans "tariff" in English; *Tarif* is the natural German word |
| rate period / Peak / Off-Peak | Tarifzeit / Spitzenlast / Schwachlast | Period names come from the user's Tesla plan — translate only generic UI mentions (as shipped: Peak/Off-Peak stayed English as plan-data period names; only generic "rate period" = Tarifzeit translated) |
| billing cycle | Abrechnungszeitraum | |
| Home / home use | Zuhause / Verbrauch zu Hause | Tile label stays short: "Zuhause" |
| backup reserve | Notstromreserve | Tesla's own German term is *Notstromreserve* |
| Sync to Tesla / Check Tesla | Mit Tesla synchronisieren / Tesla prüfen | Button length in German — check layout |
| fixed comparison plan | Festpreis-Vergleichstarif | Long; may need short form "Vergleichstarif" in titles |
| net export / net import | Nettoexport / Nettoimport | Daily/live totals only |
| Verified by you / Entered by you | Von dir bestätigt / Von dir eingegeben | Keep du-form consistent (see below) |

Voice in German: plain, calm, benefit-first, "about/estimated" where numbers are estimates, no
exclamation marks. Address the user as **du** (consistent with Tesla's German app voice) —
confirm at glossary review.

## Delivery phases (separate draft PRs, in order)

1. **Plumbing**: `Localizable.xcstrings` in `Shared/` plus per-target `InfoPlist.xcstrings`,
   `developmentLanguage: en`; catalogs verified compiling into app + widgets. Derived-regions
   reality: generated `knownRegions=(Base, en)` at this phase — there is no present-but-
   untranslated `de` locale; `de` enters `knownRegions` automatically only once German entries
   land in the catalogs. CLI builds do not write extracted keys back (IDE GUI builds only, and
   only with `SWIFT_EMIT_LOC_STRINGS = YES` — currently OFF in this project, so a GUI build
   today may extract nothing). Chevron flips.
2. **Conversion** (per feature batch): Home/Day → Bill/Savings → Smart Shift/Load Timing →
   Solar System/Solar Health → Settings/Sites/Auth/Connections → Battery Hold + Shared
   widget/Live Activity → Trmnl preview. Demo-mode sample *content* (names, fixtures) stays
   English; demo UI chrome localizes with the views. Each batch: `./cmd/ios-app/lint.sh` +
   `./cmd/ios-app/run-tests.sh --quick`.
3. **Glossary gate**: owner approves the table above (with edits).
4. **German fill**: full `de` translations, entries marked needs-review → translated on
   approval; German + accessibility-Dynamic-Type screenshot pass (screenshots target).
5. **App Store de**: German metadata (subtitle/description/keywords/what's new) via the `asc`
   CLI workflow in [`ASC.md`](../../ASC.md), German screenshots. May ride the same release.

## Spanish plan (follow-up, tracked in TODO.md)

- Add `es` entries to the catalogs (knownRegions derives automatically); translations only — keys are stable by design.
- Scope first to Puerto Rico (dense existing fleet: 68,799–81,199 Tesla VPP enrolments),
  then neutral/Mexican Spanish review; decide `es` vs `es-MX`/`es-PR` variants at that time.
- App Store `es` listing after UI strings.
- Trigger to start: German ship feedback or a simple internal threshold (e.g. share of
  installs from `es` locales) — revisit when German lands.

## Testing

- `./cmd/ios-app/lint.sh` (SwiftFormat + SwiftLint `--strict`) on every PR.
- `./cmd/ios-app/run-tests.sh --quick` while iterating; full `./cmd/ios-app/run-tests.sh`
  before each PR. `run-core-tests.sh` only if `PWUsageCore` is touched (it should not be).
- New tests: key presentation formatters and pluralized strings resolved under `de_DE`
  (money, dates, kWh) alongside the existing en_US assertions.
- Manual QA: scheme language override `de` + pseudolocalization; widget + Live Activity +
  Control Center control rendered in German on device/simulator.
- Catalog hygiene: after each conversion batch, confirm no `String(localized:)` key lacks a
  `defaultValue`, and no presentation helper still hand-builds user sentences
  (grep audit for `String(format:` in presentation files).

## Risks

- **Catalog merge conflicts**: one JSON file touched by every batch. Mitigation: phased PRs
  land sequentially; stable keys keep conflicts mechanical.
- **Generated-symbol churn** if English copy keys are used for presentation strings — avoided
  by stable dotted keys there (English-copy keys remain only for SwiftUI literals).
- **Widget bundle resolution**: if `String(localized:)` in Shared code resolves against the
  wrong bundle in the extension, widget strings silently fall back to English. Mitigation:
  verify on the widget target in phase 1 with one deliberately translated widget string.
- **Length**: German Smart Shift/Battery Saver sentences at accessibility sizes — layout audit
  in phase 2 batches, screenshot pass in phase 4.
