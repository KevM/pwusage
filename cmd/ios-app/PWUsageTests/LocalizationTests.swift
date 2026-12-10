import Foundation
@testable import PWUsage
import Testing

/// German-locale coverage that does not depend on the test host's locale.
///
/// Date, money and number assertions go through helpers with an injected `Locale`
/// (the scheme pins en_US, and mutating the host locale is not an option). Plural
/// assertions load the compiled `de.lproj` from the host app bundle directly:
/// `Bundle.main` resolves en_US in this test host even with `locale: de_DE`
/// (preferred-localization artifact), while a sub-bundle built from the app's
/// `de.lproj` path resolves German, which is also the on-device resolution path.
/// Source-catalog completeness/parity lives in `cmd/ios-app/localization-verify.py`.
@Suite("German Locale")
struct LocalizationTests {
    static let german = Locale(identifier: "de_DE")

    /// The host app's compiled German localization, as its `de.lproj` sub-bundle.
    static func germanBundle() throws -> Bundle {
        let url = try #require(
            Bundle.main.url(forResource: "de", withExtension: "lproj"),
            "host app bundle has no de.lproj"
        )
        return try #require(Bundle(url: url), "de.lproj is not a readable bundle")
    }

    static func spelledGerman(_ count: Int) -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .spellOut
        formatter.locale = german
        return formatter.string(for: count) ?? "\(count)"
    }

    @Test("German money formatting uses de_DE separators and explicit currency code")
    func germanMoneyFormatting() {
        let text = TodayEnergyPresentation.money(1234.5, currency: "EUR", locale: Self.german)
        #expect(text.contains("1.234,50"))
    }

    @Test("German month names come through the timeline formatting helper")
    func germanMonthNames() {
        #expect(RatePlanTimelineFormatting.fullMonthName(3, locale: Self.german) == "März")
        #expect(RatePlanTimelineFormatting.displayDate("2026-03-15", locale: Self.german)
            .contains("März"))
    }

    @Test("German kWh and kW numbers use the decimal comma")
    func germanEnergyNumberPrecision() {
        #expect(DashboardPresentation.liveLoadBalance(3.25, locale: Self.german)
            .contains("3,3 kWh"))
        #expect(SolarSystemDetailsRows.kilowatts(3.3, locale: Self.german) == "3,3 kW")
    }

    @Test("Collected system description reorders plural arguments in German")
    func germanPanelGroupsPlurals() throws {
        let bundle = try Self.germanBundle()
        func groups(_ count: Int) -> String {
            String(
                localized: "settings.siteHistory.describe.panelGroups",
                defaultValue: "\(count) \(Self.spelledGerman(count)) panel groups",
                bundle: bundle,
                locale: Self.german
            )
        }
        #expect(groups(1) == "eins Panelgruppe")
        #expect(groups(2) == "zwei Panelgruppen")
    }

    @Test("Health score progress keeps clear-day plurals in German")
    func germanHealthScoreProgressPlurals() throws {
        let bundle = try Self.germanBundle()
        func progress(_ clearDays: Int) -> String {
            String(
                localized: "solar.healthScore.progress",
                defaultValue: "\(clearDays) \("1") of \("4") seasons · clear days",
                bundle: bundle,
                locale: Self.german
            )
        }
        #expect(progress(1).contains("1 klarer Tag"))
        #expect(progress(1).contains("von"))
        #expect(progress(2).contains("2 klare Tage"))
    }

    @Test("Finding confidence days keep clear-day plurals in German")
    func germanFindingConfidenceDayPlurals() throws {
        let bundle = try Self.germanBundle()
        func confidence(_ clearDays: Int) -> String {
            String(
                localized: "solar.health.findingConfidenceDays",
                defaultValue: "\(clearDays) \("Zuverlässig") · clear days",
                bundle: bundle,
                locale: Self.german
            )
        }
        #expect(confidence(1) == "Zuverlässig · 1 klarer Tag")
        #expect(confidence(2) == "Zuverlässig · 2 klare Tage")
    }

    @Test("Freshness minutes pluralize in German, sentence-initial and mid-sentence")
    func germanFreshnessMinutePlurals() throws {
        let bundle = try Self.germanBundle()
        func updated(_ minutes: Int) -> String {
            String(
                localized: "home.dashboard.freshness.updatedMinutesAgo",
                defaultValue: "Updated \(minutes) min ago",
                bundle: bundle,
                locale: Self.german
            )
        }
        func staleLower(_ minutes: Int) -> String {
            String(
                localized: "home.dashboard.freshness.lower.staleMinutesAgo",
                defaultValue: "stale · updated \(minutes) min ago",
                bundle: bundle,
                locale: Self.german
            )
        }
        #expect(updated(1) == "Aktualisiert vor 1 Minute")
        #expect(updated(2) == "Aktualisiert vor 2 Minuten")
        #expect(staleLower(1) == "veraltet · aktualisiert vor 1 Minute")
        #expect(staleLower(2) == "veraltet · aktualisiert vor 2 Minuten")
    }

    @Test("TRMNL device count pluralizes Gerät/Geräte in German")
    func germanDeviceCountPlurals() throws {
        let bundle = try Self.germanBundle()
        func devices(_ count: Int) -> String {
            String(
                localized: "trmnl.deviceCountLabel",
                defaultValue: "\(count) devices",
                bundle: bundle,
                locale: Self.german
            )
        }
        #expect(devices(1) == "1 Gerät")
        #expect(devices(2) == "2 Geräte")
    }

    @Test("Native-review strings still render through the German bundle")
    func germanNativeReviewStringsRender() throws {
        let bundle = try Self.germanBundle()
        let shared = String(
            localized: "connections.detail.sharedAcross",
            defaultValue: "Shared across \(3, format: .number.grouping(.never)) homes",
            bundle: bundle,
            locale: Self.german
        )
        #expect(shared == "Geteilt über 3 Zuhause")
        let accessory = String(
            localized: "batterySaver.accessory.title",
            defaultValue: "Battery holding at \(80, format: .number.grouping(.never))%",
            bundle: bundle,
            locale: Self.german
        )
        #expect(accessory == "Battery Saver hält den Akku bei 80%")
    }

    @Test("Powerwall warning renders the German rate-plan review copy")
    func germanPowerwallWarningRenders() throws {
        let bundle = try Self.germanBundle()
        let warning = String(
            localized: "bill.ratePlan.review.powerwallWarning",
            defaultValue: """
            This changes the rates PWUsage uses for bills and savings estimates. \
            Your Powerwall will continue using the plan saved in Tesla. \
            Check the prices, time periods, export rates, and effective date against your utility bill.
            """,
            bundle: bundle,
            locale: Self.german
        )
        #expect(warning == """
        Dies ändert die Tarife, die PWUsage für Rechnungen und Einsparungsschätzungen verwendet. \
        Deine Powerwall verwendet weiterhin den in Tesla gespeicherten Plan. \
        Prüfe Preise, Tarifzeiten, Exporttarife und das Wirksamkeitsdatum anhand deiner Versorgerrechnung.
        """)
        #expect(warning.contains("weiterhin den in Tesla gespeicherten Plan"))
    }

    // Localizable only: InfoPlist catalogs are covered by localization-verify.py, not here.
    @Test("Compiled de Localizable carries every source catalog key")
    func compiledGermanCatalogIsComplete() throws {
        let bundle = try Self.germanBundle()
        let stringsURL = try #require(bundle.url(forResource: "Localizable", withExtension: "strings"))
        let dictURL = try #require(bundle.url(forResource: "Localizable", withExtension: "stringsdict"))
        func keys(at url: URL) throws -> [String] {
            let object = try PropertyListSerialization.propertyList(
                from: Data(contentsOf: url), format: nil
            )
            return Array(try #require(object as? [String: Any]).keys)
        }
        let plain = try keys(at: stringsURL)
        let plural = try keys(at: dictURL)
        let compiled = Set(plain).union(plural)
        // Floor, not equality: catches deletions/shrinkage without punishing legitimate additions.
        #expect(compiled.count >= 1284)
        #expect(compiled.contains("trmnl.deviceCountLabel"))
        #expect(compiled.contains("solar.healthScore.progress"))
        #expect(compiled.contains("batterySaver.accessory.title"))
    }
}
