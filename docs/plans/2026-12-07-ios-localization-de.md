# iOS German Localization Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Ship the PWUsage iOS app, widgets, Live Activity, and Battery Saver control fully localized to German, on stable keys that make Spanish (`es`) a translation-only follow-up.

**Architecture:** One String Catalog (`Localizable.xcstrings`) in `Shared/` compiled into both the app and widget targets, plus a per-target `InfoPlist.xcstrings` in each target folder. SwiftUI literals auto-extract (IDE GUI builds only, and only with `SWIFT_EMIT_LOC_STRINGS = YES` — currently OFF in this project; CLI builds do not write back — see Task 1); presentation-layer helpers keep returning `String` but resolve via `String(localized:)` with stable dotted keys and English `defaultValue`s; deferred/system surfaces carry `LocalizedStringResource`. Work lands in phased draft PRs per the design doc.

**Tech Stack:** Swift 6 / SwiftUI (iOS 18), XcodeGen (`project.yml` → generated project), String Catalogs with generated symbols (`STRING_CATALOG_GENERATE_SYMBOLS: YES` already set), Swift Testing, `./cmd/ios-app/lint.sh` + `run-tests.sh`.

**Design:** [2026-12-07-ios-localization-de-design.md](./2026-12-07-ios-localization-de-design.md) — read it first; the glossary table there is the Task 10 review gate.

---

### Task 1: Catalog plumbing (PR 1)

**Files:**
- Create: `cmd/ios-app/Shared/Localizable.xcstrings`
- Create: `cmd/ios-app/PWUsage/InfoPlist.xcstrings` (app target only)
- Create: `cmd/ios-app/PWUsageWidgets/InfoPlist.xcstrings` (widget target only)
- Modify: `cmd/ios-app/project.yml` (options: `developmentLanguage`)
- Modify (generated): `cmd/ios-app/PWUsage.xcodeproj/project.pbxproj` — gitignored and regenerated locally; never commit it

**Step 1: Create the catalogs**

```json
{
  "sourceLanguage": "en",
  "strings" : {
  },
  "version" : "1.1"
}
```

Same content for all three files. Version `1.1` is required for generated symbols. The
InfoPlist catalogs are per-target (not shared) because a shared catalog cannot express
different per-locale `CFBundleDisplayName` values for the app (`pwusage`) and the widget
(`Today's Energy`) bundles.

**Step 2: Declare the development language in `project.yml`**

Under `options:` add:

```yaml
  developmentLanguage: en
```

XcodeGen has no supported `developmentRegion`/`knownRegions` options keys (both are
ignored with an "Unknown key" warning — XcodeGen 2.49, verified 2026-12-07). It derives `knownRegions` from the development
language plus the locales present in `.xcstrings` catalogs, so `de` enters `knownRegions`
automatically once German translations land in the catalogs — there is no supported way to
force `de` earlier, and placeholder translations are not acceptable.

**Step 3: Regenerate and verify**

Run: `./cmd/ios-app/generate.sh` (or any `run-tests.sh` invocation, which regenerates).
Verify in the generated `project.pbxproj`: `developmentRegion = en;`,
`knownRegions = (Base, en)` at this commit (`de` appears automatically once German entries
exist in the catalogs); `Localizable.xcstrings` (in `Shared/`) is in **both** targets'
Resources, while each per-target `InfoPlist.xcstrings` is **only** in its own target's
Resources (`PWUsage/InfoPlist.xcstrings` → PWUsage only; `PWUsageWidgets/InfoPlist.xcstrings`
→ PWUsageWidgets only). Generation must be warning-free. If XcodeGen drops
`knownRegions`, stop and fix the generator usage before proceeding — do not hand-edit pbxproj
as the permanent solution.

**Step 4: Build and confirm extraction**

Run: `./cmd/ios-app/run-tests.sh --quick`
Expected: build succeeds and the widget target compiles against the same catalog. The catalogs
stay empty at this commit (verified 2026-12-07): CLI `xcodebuild` compiles `.xcstrings` files
but does **not** write auto-extracted SwiftUI literal keys back to the source catalog — that
write-back is an Xcode IDE (GUI build) behavior, and it presupposes
`SWIFT_EMIT_LOC_STRINGS = YES`, which is currently **OFF** in this project (effective `NO`,
not set in `project.yml`; verified via `-showBuildSettings`, 2026-12-07) — so a GUI build
today may extract nothing. An empty catalog is safe meanwhile: at runtime SwiftUI falls back
to the literal key itself when a key is absent from the catalog. Any first-GUI-build
extraction diff follows Task 11 Step 0's clean/review discipline: review it before
committing — never commit it blind.

**Step 5: Prove widget-bundle resolution**

Temporarily add a `de` translation for the widget title key (`Today's Metric`) in the catalog,
render the widget/preview in a `de` scheme override, confirm German appears (proves the
extension bundle resolves the Shared catalog). Revert the temporary translation.

**Step 6: Commit**

```bash
git add cmd/ios-app/Shared/Localizable.xcstrings cmd/ios-app/PWUsage/InfoPlist.xcstrings cmd/ios-app/PWUsageWidgets/InfoPlist.xcstrings cmd/ios-app/project.yml docs/plans/2026-12-07-ios-localization-de.md docs/plans/2026-12-07-ios-localization-de-design.md
git commit -m "feat(ios): add String Catalogs and declare developmentLanguage en" -m "de enters knownRegions automatically when German translations land: XcodeGen derives regions from catalog locales. Catalogs start empty — CLI builds do not write extracted keys back (IDE-only); the plan's Task 11 extract+clean step populates them."
```

### Task 2: Shared surfaces — widget tiles and Live Activity (PR 2)

**Files:**
- Modify: `cmd/ios-app/Shared/TodayEnergyPresentation.swift`
- Modify: `cmd/ios-app/Shared/BatteryHold/BatteryHoldActivityPresentation.swift`
- Modify: `cmd/ios-app/Shared/BatteryHold/BatteryHoldActivityAttributes.swift` (ContentState if needed)
- Modify: `cmd/ios-app/Shared/TodayEnergySingleMetricContent.swift`, `cmd/ios-app/Shared/MetricTile.swift` (only if they build strings)

**Step 1: `TodayEnergyPresentation` conversions**

- `energy(_:)` / `signedEnergy(_:)`: replace `String(format: "%.1f kWh", …)` with a localized
  format key, e.g. `String(localized: "shared.todayEnergy.energyValue \(formatted, format: .number.precision(.fractionLength(1))) kWh", …)` — in the catalog this becomes the pattern `%1$@ kWh` with a number-format variation; keep the ↓/↑ direction arrows as symbols outside the localized string.
- `money(_:currency:locale:)`: keep the injected-locale signature and explicit currency code;
  switch `NumberFormatter` to `amount.formatted(.currency(code:).locale(locale))`.
- `batteryText/homeLoadText/peakText/clock/kilowatts`: stable keys
  (`shared.batteryHold.batteryPercent`, `shared.batteryHold.homeLoad`, …) with current English
  as `defaultValue`; numbers via interpolation formats, not `String(format:)`.

**Step 2: Live Activity presentation → `LocalizedStringResource`**

Change `Status.text` and the `headline(_:)`/`status(_:_:)` returns from `String` to
`LocalizedStringResource`, updating call sites in the Live Activity views and
`BatteryHoldPresentation` (app target). Each resource is built from a stable key, e.g.
`LocalizedStringResource("shared.batteryHold.status.restoring", defaultValue: "Restoring")`.
Verify `BatteryHoldActivityAttributes.ContentState` still conforms (`Codable`/`Sendable`)
with a build; if `LocalizedStringResource` blocks conformance, keep `String` in ContentState
and resolve with `String(localized:)` inside the extension views instead — note the choice in
the PR description.

**Step 3: Verify**

Run: `./cmd/ios-app/lint.sh` then `./cmd/ios-app/run-tests.sh --quick`
Expected: clean; existing presentation tests pass unchanged in en_US.

**Step 4: Commit**

```bash
git commit -m "feat(ios): localize shared widget and Live Activity strings"
```

### Task 3: Home and Day batch (PR 3)

**Files:**
- Modify: `cmd/ios-app/PWUsage/Views/Home/DashboardPresentation.swift`
- Modify: `cmd/ios-app/PWUsage/Views/Home/DashboardPresentation+LiveScoreboard.swift`
- Modify: `cmd/ios-app/PWUsage/Views/Home/HomeLoadingPresentation.swift`
- Modify: `cmd/ios-app/PWUsage/Views/Day/DayEnergyPresentation.swift`
- Modify: `cmd/ios-app/PWUsage/Views/Home/DashboardView.swift`, `DashboardView+Loading.swift`, `cmd/ios-app/PWUsage/Views/Day/DayEnergyView.swift` (string-building call sites only)

**Step 1: Convert helpers to stable keys**

Pattern for every user-facing sentence/number string, e.g.:

```swift
// Before
return "Home \(kilowatts) kW"
// After
return String(localized: "home.day.homePower \(kilowatts, format: .number.precision(.fractionLength(1))) kW")
```

**Step 2: Decide the hardcoded `en_US` sites**

- `DayEnergyPresentation.swift:47` kW number: drop `.locale(en_US)` → current locale (German decimal comma is correct in German UI).
- Any retained fixed-locale formatting gets a comment: `// Internal axis label; intentionally locale-fixed.`

**Step 3: Chevron flips**

Add `.flipsForRightToLeftLayoutDirection(true)` to directional chevrons in
`DayEnergyView.swift` (previous/next day) and `DashboardView+Loading.swift` disclosures.

**Step 4: Verify and commit**

Run: `./cmd/ios-app/lint.sh && ./cmd/ios-app/run-tests.sh --quick`
Commit: `feat(ios): localize Home and Day presentation strings`

### Task 4: Bill and Savings batch (PR 4)

**Files:**
- Modify: `cmd/ios-app/PWUsage/Views/Bill/BillOutlookPresentation.swift`
- Modify: `cmd/ios-app/PWUsage/Models/Bill/FixedComparisonPresentation.swift`
- Modify: `cmd/ios-app/PWUsage/Models/Bill/RateEstimatesPresentation.swift`
- Modify: `cmd/ios-app/PWUsage/Models/Bill/RatePlanDraft+Presentation.swift`
- Modify: `cmd/ios-app/PWUsage/Models/Bill/RatePlanHistoryPresentation.swift`
- Modify: `cmd/ios-app/PWUsage/Models/Bill/RatePlanReviewPresentation.swift`
- Modify: `cmd/ios-app/PWUsage/Models/Bill/TeslaDivergenceCopy.swift`
- Modify: `cmd/ios-app/PWUsage/Models/BillingDayPresentation.swift`
- Modify: `cmd/ios-app/PWUsage/Views/Shared/SavingsPresentation.swift`
- Modify: `cmd/ios-app/PWUsage/Views/Shared/PaybackPresentation.swift`

**Step 1: Convert per the Task 3 pattern**, keys prefixed `bill.*`. Sentences with estimates
keep "about/estimated" wording from `docs/voice-and-terms.md` in the English `defaultValue`.

**Step 2: Locale decisions**

- `TeslaDivergenceCopy.swift:17`: drop hardcoded `en_US` day formatting → current locale.
- `RatePlanReviewPresentation.swift:146`: GMT `en_US` style is an internal day key — keep it,
  add the explanatory comment. Do not "localize" it.
- `SiteHistoryPresentation` NumberFormatter (Settings batch, Task 6) is the same pattern.

**Step 3: Plurals** — grep this batch for manual singular/plural branches
(`count == 1 ? … : …`); replace with a single interpolated key and let the catalog carry
`one`/`other` variants.

**Step 4: Verify and commit**

Run: `./cmd/ios-app/lint.sh && ./cmd/ios-app/run-tests.sh --quick`
Commit: `feat(ios): localize Bill and Savings presentation strings`

### Task 5: Smart Shift / Load Timing batch (PR 5)

**Files:**
- Modify: `cmd/ios-app/PWUsage/Views/LoadTiming/SmartShiftPresentation.swift` and its extensions (`+Bars`, `+Choices`, `+Context`, `+Guidance`, `+Lanes`, `+Messages`)
- Modify: `cmd/ios-app/PWUsage/Views/LoadTiming/LoadTimingPresentation.swift`
- Modify: `cmd/ios-app/PWUsage/Views/LoadTiming/LoadTimingForecastPresentation.swift`
- Modify: `cmd/ios-app/PWUsage/Views/LoadTiming/LoadTimingView+Presentation.swift`
- Modify: `cmd/ios-app/PWUsage/Views/LoadTiming/SmartShiftPresentation+Messages.swift` (its `DateFormatter` → `FormatStyle`)

**Step 1: Convert to stable keys** prefixed `smartShift.*`. Apply voice rules exactly:
bank/banked/owed and "Save <amount>" phrasing preserved in English `defaultValue`s; these
become glossary entries in Task 10, not ad-hoc translations.

**Step 2: Verify and commit**

Run: `./cmd/ios-app/lint.sh && ./cmd/ios-app/run-tests.sh --quick`
Commit: `feat(ios): localize Smart Shift presentation strings`

### Task 6: Solar, Settings, Sites, Auth, Connections, Battery Hold batches (PRs 6–8)

**Files:**
- Solar: `cmd/ios-app/PWUsage/Views/SolarSystem/SolarHealthScorePresentation.swift`, `cmd/ios-app/PWUsage/Views/SolarSystem/SiteDeepHistoryPresentation.swift`
- Settings etc.: `cmd/ios-app/PWUsage/Views/Settings/SiteHistoryPresentation.swift`, `cmd/ios-app/PWUsage/Models/Connections/ConnectionsPresentation.swift`, `cmd/ios-app/PWUsage/Views/BatteryHold/BatteryHoldPresentation.swift`, `cmd/ios-app/PWUsage/Models/BillingDayPresentation.swift` (if not done in Task 4)
- Views in `cmd/ios-app/PWUsage/Views/Settings/`, `Views/Sites/`, `Views/Auth/`, `Views/Connections/`, `Views/Solar/`, `Views/SolarSystem/` (call-site strings only; literals auto-extract — IDE GUI builds only, with `SWIFT_EMIT_LOC_STRINGS = YES` currently OFF; CLI builds do not write back — see Task 1)

**Step 1: Convert per feature batch** using the Task 3 pattern; keys prefixed `solar.*`,
`settings.*`, `batterySaver.*`, `connections.*`, `auth.*`, `sites.*`.

**Step 2: `SiteHistoryPresentation` NumberFormatter → `FormatStyle`** with explicit locale
parameter following the `TodayEnergyPresentation.money` pattern.

**Step 3: Verify each batch and commit separately**

Run after each: `./cmd/ios-app/lint.sh && ./cmd/ios-app/run-tests.sh --quick`
Commits: `feat(ios): localize Solar presentation strings`,
`feat(ios): localize Settings and Sites presentation strings`,
`feat(ios): localize Battery Saver presentation strings`

### Task 7: TRMNL preview batch (PR 9)

**Files:**
- Modify: `cmd/ios-app/PWUsage/Views/Trmnl/TrmnlPresentation.swift` and call sites in `cmd/ios-app/PWUsage/Views/Trmnl/`

**Step 1:** Convert preview chrome strings (steppers, labels) with stable keys prefixed
`trmnl.*`. Sample device content/fixtures stay English — they mirror web TRMNL markup copy,
which is out of scope for this plan (separate web localization decision).

**Step 2: Chevron flips** in `TrmnlFullScreenPreview.swift` steppers.

**Step 3: Verify and commit**

Run: `./cmd/ios-app/lint.sh && ./cmd/ios-app/run-tests.sh --quick`
Commit: `feat(ios): localize TRMNL preview strings`

### Task 8: Formatting and RTL sweep (PR 10)

**Files:**
- Audit across: `cmd/ios-app/PWUsage/`, `cmd/ios-app/Shared/`, `cmd/ios-app/PWUsageWidgets/`

**Step 1: `String(format:` audit**

Run: `grep -rn "String(format:" cmd/ios-app/PWUsage cmd/ios-app/Shared cmd/ios-app/PWUsageWidgets`
Classify each hit: user-facing → convert (Tasks 2–7 pattern); hashing/URL/internal
(`%02x`, coordinates, `%04d-%02d-%02d` day keys) → leave, and add a one-line comment only
where a future reader might mistake it for display copy. ISO8601 parsing untouched.

**Step 2: Remaining directional images**

`grep -rn "chevron.left\|chevron.right" cmd/ios-app/PWUsage cmd/ios-app/Shared` — every
directional use gets `.flipsForRightToLeftLayoutDirection(true)` unless it is a chart/decoration
that must not mirror (justify in PR description).

**Step 3: Fixed-width audit** on Smart Shift and Battery Saver screens: replace fixed-width
text frames that would truncate German with flexible sizing (`fixedSize(horizontal: false, vertical: true)`),
verified in Task 12 screenshots.

**Step 4: Verify and commit**

Run: `./cmd/ios-app/lint.sh && ./cmd/ios-app/run-tests.sh --quick`
Commit: `feat(ios): finish formatting and RTL audit for localization`

### Task 9: Catalog hygiene check

**Step 1:** Confirm every `String(localized:)` call has a stable dotted key + English
`defaultValue`:

Run: `python3 cmd/ios-app/localization-audit.py` (repo root; paren-balanced scan of
`PWUsage/` + `Shared/`, exits non-zero on any literal key that is missing a dot, contains
a space, or lacks `defaultValue:` — re-run it before and after Task 11's translation fill).
Secondary spot-check: `grep -rn "String(localized:" cmd/ios-app/PWUsage cmd/ios-app/Shared`
Expected: zero English-sentence keys from the presentation layer (SwiftUI literals in views
are exempt — they auto-extract (IDE GUI builds only, with `SWIFT_EMIT_LOC_STRINGS = YES` currently OFF; CLI builds do not write back — see Task 1)).

**Step 2:** Adopt generated symbols for manual keys file-by-file where the call site is a
SwiftUI text initializer (`Text(.billSavingsFixedPlanTitle)`), only in files already touched.
Do not churn untouched files for this.

**Step 3:** Commit any stragglers from Tasks 2–8:
`chore(ios): catalog hygiene for localization keys`

### Task 10: Glossary review gate (STOP — owner approval required)

**Step 1:** Present the glossary table from the design doc
([2026-12-07-ios-localization-de-design.md](./2026-12-07-ios-localization-de-design.md))
with any edits from conversion (new terms encountered in Tasks 2–8).

**Step 2:** Owner approves/edits, including: du-form, *job* → Verbraucher?, *export cushion* →
Exportpuffer?, *bank/owed* renderings, *rate plan* → Tarifplan?

Do not start Task 11 until the owner replies with approval.

### Task 11: German translation fill (PR 11)

**Files:**
- Modify: `cmd/ios-app/Shared/Localizable.xcstrings` (add `de` to every key)
- Modify: `cmd/ios-app/PWUsage/InfoPlist.xcstrings` (add `de` — `NSLocationWhenInUseUsageDescription`; app `CFBundleDisplayName` stays `pwusage`)
- Modify: `cmd/ios-app/PWUsageWidgets/InfoPlist.xcstrings` (add `de` — widget `CFBundleDisplayName` "Today's Energy")

**Step 0 (pre-step): Populate the catalog with all keys**

Before translating, make sure every user-facing key exists in the catalogs. The required
path is the verified-working CLI lightweight extraction, done copy-first with `--append`:

1. **Validate on a copy first.** Copy `cmd/ios-app/Shared/Localizable.xcstrings` to a temp
   directory and work only on the copy — never experiment on the committed catalog. Keep the
   filename: the copy must be `<temp>/Localizable.xcstrings`, because `--append` merges into
   `Localizable.xcstrings` in the output directory — a renamed copy would make append create
   a fresh catalog and silently drop pre-existing manual keys.
2. **Extract into the copy.** Run:

   ```bash
   xcrun xcstringstool extract <files> --modern-localizable-strings --SwiftUI --output-format xcstrings --append --output-directory <temp dir>
   ```

   Both mode flags are required (verified 2026-12-07 on catalog copies: without them the
   command extracts nothing; with them, keys extract correctly, including the junk keys
   cleanup in step 3 already anticipates).

   with `<files>` = the app's Swift sources: `PWUsage/`, `Shared/`, and
   `PWUsageWidgets/` `*.swift` only (e.g. `find cmd/ios-app/PWUsage cmd/ios-app/Shared
   cmd/ios-app/PWUsageWidgets -name '*.swift'`). Exclude test targets. Demo fixture /
   sample-data sentences that land in the output are removed during cleanup (step 3).
3. **Inspect and clean the merged copy** (compare key count before/after; use
   `git diff --no-index` against the committed catalog or equivalent):
   - drop junk keys (e.g. `%`, `%arg`, `0`, `—`) and demo fixture/sample-data sentences;
   - review every `%arg`-placeholder key against its call site;
   - **manually add** titles that lightweight extraction misses — specifically
     implicit-literal `LocalizedStringResource` assignments such as `Today's Metric`.
     (Compiler-emit extraction would catch those; lightweight `extract` does not. Name that
     distinction when adding them by hand.)
4. **Replace and verify, don't assume.** Only after cleanup, replace the committed catalog
   with the cleaned copy, and confirm a build with generated symbols enabled still compiles
   (`STRING_CATALOG_GENERATE_SYMBOLS: YES` — verify by building, e.g.
   `./cmd/ios-app/run-tests.sh --quick`). Then commit that extraction as its own commit
   before adding German translations.

Why copy-first + `--append` is required: the invocation needs the `xcrun` prefix
(`xcrun xcstringstool extract …`; the tool is not bare on PATH), the default output format
is `.stringsdata` not `.xcstrings`, and `--output-format xcstrings` **without `--append`
overwrites** existing catalog files in the output directory — which can clobber the manual
keys added in Tasks 2–8. Appending into a throwaway copy avoids both failure modes.

Cross-check only (demoted — do not rely on this path without re-validating): building first
and merging compiler-emitted `.stringsdata` with `xcstringstool sync` has verified traps in
this project — effective `SWIFT_EMIT_LOC_STRINGS = NO` (not set in `project.yml`; verified
via `-showBuildSettings`, 2026-12-07), so no per-target compiler stringsdata is emitted by
default; `run-tests.sh`'s DerivedData is a self-deleting mktemp (use `PWUSAGE_DERIVED_DATA`
or `xcodebuild -derivedDataPath` if pursuing this path); emit-on produces hundreds of
per-source-file `.stringsdata` files (exclude `ExtractedAppShortcutsMetadata.*`); and `sync`
was observed to no-op against a catalog copy on Xcode 27.2 (2026-12-07). If this path is
ever retried, validate it on a copy first, exactly as above.

Any first-GUI-build extraction diff follows this step's clean/review discipline: review it
before committing — never commit it blind. (Note the GUI prerequisite in Task 1 Step 4:
`SWIFT_EMIT_LOC_STRINGS = YES`, currently OFF, so a GUI build today may extract nothing.)

**Step 1: Translate in batches by key prefix** (`home.*`, `bill.*`, `smartShift.*`, `solar.*`,
`settings.*`, `batterySaver.*`, `shared.*`, SwiftUI-literal keys, InfoPlist). Voice: plain,
calm, benefit-first; "about/estimated" preserved; no exclamation marks; Smart Shift and
Battery Saver kept in English. Mark each batch `translated` in the catalog only after the
glossary gate; leave `needs-review` where a rendering is uncertain and list them for the owner.

**Step 2: Plurals** — supply `one` and `other` German variants for every count key
(e.g. `1 Tag` / `2 Tage`).

**Step 3: Verify**

Run: `./cmd/ios-app/lint.sh && ./cmd/ios-app/run-tests.sh --quick`
Spot-check: scheme override `de` renders Home, Bill, Smart Shift, Settings without
truncation at accessibility sizes.

**Step 4: Commit**

```bash
git commit -m "feat(ios): add German translations"
```

### Task 12: Locale tests and visual QA (PR 12)

**Files:**
- Create: `cmd/ios-app/PWUsageTests/LocalizationTests.swift`

**Step 1: Write locale tests** (Swift Testing, `@Suite`/`@Test`):

```swift
@Test("German money formatting uses de_DE separators and explicit currency code")
func germanMoneyFormatting() {
    let text = TodayEnergyPresentation.money(1234.5, currency: "EUR", locale: Locale(identifier: "de_DE"))
    #expect(text.contains("1.234,50"))
}
```

Cover: money (de_DE), a date via a converted helper, kWh number precision, and one pluralized
presentation string resolved under `de`. Existing en_US assertions stay untouched.

**Step 2: Visual QA**

- Run the screenshots target under `de` (scheme language override) at default and accessibility
  Dynamic Type sizes; check Smart Shift sentences, Battery Saver sheets, Settings lists.
- Render widget, Live Activity, and Battery Saver control in German; confirm no English
  leakage and no truncated titles.

**Step 3: Verify and commit**

Run: `./cmd/ios-app/lint.sh && ./cmd/ios-app/run-tests.sh`
Commit: `test(ios): add German locale tests and finish localization QA`

### Task 13: German App Store metadata (PR 13 or release checklist)

**Step 1:** Read `ASC.md` (repo root) and follow its metadata workflow for the `de` locale:
subtitle, description, keywords, what's new — reusing the approved glossary (Smart Shift /
Battery Saver kept in English; do not invent German feature names in listing copy).

**Step 2:** German screenshots from Task 12 into the `de` listing.

**Step 3:** Record completion in the PR description; this task may ride the release PR rather
than its own branch if the release is imminent.

### Task 14: Spanish follow-up (separate branch when triggered)

**Step 1:** Add `es` entries to the catalogs (knownRegions derives automatically); translate
key-by-key (Puerto Rico usage first, neutral/Mexican variant review); supply `one`/`other`
plurals.

**Step 2:** Repeat Task 12's locale/visual QA for `es`; add App Store `es` listing.

**Step 3:** Update `TODO.md` (remove the Spanish item) in that branch. Trigger: German ship
feedback or `es`-locale install share — see design doc.
