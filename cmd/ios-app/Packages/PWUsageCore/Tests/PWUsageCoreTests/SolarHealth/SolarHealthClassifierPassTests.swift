import Foundation
@testable import PWUsageCore
import Testing

@Suite("Solar health classification end-to-end")
struct SolarHealthClassifierPassTests {
    private static let south = [SolarHealthPlane.face(180, tilt: 25, kw: 5)]
    private static let scope = SolarForecastSiteScope(accountScopeID: "test-account", siteID: "site-1")

    private static func folder() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("solar-health-\(UUID().uuidString)")
    }

    private static func runPass(
        site: SyntheticSolarSite,
        samples: [(timestamp: Date, solarWh: Double)],
        now: Date,
        manual: ManualSolarLayout? = nil
    ) throws -> (result: SolarHealthResult, manual: ManualSolarLayout) {
        let manual = manual ?? manualLayout(for: site.planes)
        let reference = try #require(SolarHealthReference(manual: manual, detected: nil))
        let timeZone = try #require(TimeZone(identifier: "America/Chicago"))
        let place = SolarHealthYearFit.Place(reference: reference, latitude: 43.4, longitude: -87.9, timeZone: timeZone)
        let context = SolarHealthPass.Context(scope: scope, cache: SolarHealthCache(directory: folder()), now: now)
        let result = try SolarHealthPass.compute(
            samples: samples, place: place, context: context, checkCancellation: {})
        return (result, manual)
    }

    private static func runPass(
        site: SyntheticSolarSite,
        from: DateComponents,
        through: DateComponents,
        now: Date,
        manual: ManualSolarLayout? = nil
    ) throws -> (result: SolarHealthResult, manual: ManualSolarLayout) {
        try runPass(site: site, samples: site.samples(from: from, through: through), now: now, manual: manual)
    }

    /// Samples across three seasons (winter, spring, summer) — enough clear days per season to
    /// freeze a baseline without synthesizing 365 days per year.
    private static func seasonalSamples(
        site: SyntheticSolarSite,
        years: ClosedRange<Int>,
        months: [Int] = [1, 4, 7],
        daysPerMonth: Int = 12
    ) -> [(timestamp: Date, solarWh: Double)] {
        years.flatMap { year in
            months.flatMap { month in
                site.samples(
                    from: DateComponents(year: year, month: month, day: 1),
                    through: DateComponents(year: year, month: month, day: daysPerMonth))
            }
        }
    }

    @Test("Synthetic clean new site produces no findings and is provisional in its first weeks")
    func cleanNewSiteProvisional() throws {
        let site = SyntheticSolarSite(planes: Self.south)
        let now = try #require(Calendar.current.date(from: DateComponents(year: 2026, month: 6, day: 15)))
        let (result, manual) = try Self.runPass(
            site: site,
            from: DateComponents(year: 2026, month: 4, day: 1),
            through: DateComponents(year: 2026, month: 4, day: 24),
            now: now)
        let report = SolarHealthClassifier.classify(result, manual: manual, now: now)

        #expect(report.visibleFindings.isEmpty)
        let pva = try #require(report.potentialVsActual)
        #expect(pva.expectedKwh > 0)
        #expect(abs(pva.ratio - 1.0) < 0.03)
        let score = try #require(report.healthScore)
        #expect(score.scoreVsNew == 1.0)
        #expect(score.isProvisional)
        #expect(abs(score.ratedEfficiency - 0.85) < 0.03)
    }

    @Test("Synthetic 5% soiling drop and recovery is classified as soiling")
    func syntheticSoiling() throws {
        let timeZone = try #require(TimeZone(identifier: "America/Chicago"))
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let start = try #require(calendar.date(from: DateComponents(year: 2026, month: 4, day: 1)))
        let fmt = DateFormatter()
        fmt.calendar = calendar
        fmt.timeZone = timeZone
        fmt.dateFormat = "yyyy-MM-dd"

        let site = SyntheticSolarSite(planes: Self.south, dayScale: { day in
            guard let date = fmt.date(from: day) else { return 1 }
            let offset = calendar.dateComponents([.day], from: start, to: date).day ?? 0
            if offset >= 5 && offset <= 15 {
                let progress = Double(offset - 5) / 10.0
                return 1.0 - 0.055 * progress
            }
            return 1.0
        })
        let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 6, day: 1)))
        let (result, manual) = try Self.runPass(
            site: site,
            from: DateComponents(year: 2026, month: 4, day: 1),
            through: DateComponents(year: 2026, month: 4, day: 30),
            now: now)
        let report = SolarHealthClassifier.classify(result, manual: manual, now: now)

        let soiling = try #require(report.visibleFindings.first { $0.kind == .soiling })
        #expect(soiling.clearDays >= 5)
        #expect(report.dirtLevel.lastRecoveredDay != nil)
    }

    @Test("A stable site stays within 1% of new once frozen")
    func stableSiteStaysNearNew() throws {
        let site = SyntheticSolarSite(planes: Self.south, capacity: { _, _ in 1 })
        let now = try #require(Calendar.current.date(from: DateComponents(year: 2026, month: 1, day: 15)))
        let (result, manual) = try Self.runPass(
            site: site,
            samples: Self.seasonalSamples(site: site, years: 2024 ... 2025),
            now: now)
        let report = SolarHealthClassifier.classify(result, manual: manual, now: now)
        let score = try #require(report.healthScore)
        #expect(abs(score.scoreVsNew - 1) < 0.01)
        #expect(!score.isProvisional)
    }

    @Test("A declining site reads about 97% after two years")
    func decliningSiteReadsAbout97Percent() throws {
        let site = SyntheticSolarSite(planes: Self.south, capacity: { year, month in
            pow(0.985, Double(year - 2024) + Double(month - 1) / 12)
        })
        let now = try #require(Calendar.current.date(from: DateComponents(year: 2027, month: 1, day: 15)))
        let (result, manual) = try Self.runPass(
            site: site,
            samples: Self.seasonalSamples(site: site, years: 2024 ... 2026),
            now: now)
        let report = SolarHealthClassifier.classify(result, manual: manual, now: now)
        let score = try #require(report.healthScore)
        #expect(abs(score.scoreVsNew - 0.970) < 0.01)
    }

    @Test("A site at 70% of its rating raises low output once frozen")
    func lowOutputSiteOnceFrozen() throws {
        let site = SyntheticSolarSite(planes: Self.south, capacity: { _, _ in 0.70 / 0.85 })
        let now = try #require(Calendar.current.date(from: DateComponents(year: 2025, month: 2, day: 15)))
        let (result, manual) = try Self.runPass(
            site: site,
            samples: Self.seasonalSamples(site: site, years: 2024 ... 2024),
            now: now)
        let report = SolarHealthClassifier.classify(result, manual: manual, now: now)

        #expect(report.allFindings.contains { $0.kind == .lowOutput })
    }

    @Test("Too few panels entered raises the check-your-panels prompt")
    func tooFewPanelsEntered() throws {
        let site = SyntheticSolarSite(planes: Self.south, capacity: { _, _ in 1.10 / 0.9 })
        let now = try #require(Calendar.current.date(from: DateComponents(year: 2025, month: 2, day: 15)))
        let (result, manual) = try Self.runPass(
            site: site,
            samples: Self.seasonalSamples(site: site, years: 2024 ... 2024),
            now: now)
        let report = SolarHealthClassifier.classify(result, manual: manual, now: now)

        let score = try #require(report.healthScore)
        #expect(score.isAboveHealthyRange)
        #expect(!report.allFindings.contains { $0.kind == .lowOutput })
    }

    @Test("A summer-only site is provisional with its seasons and clear days, and no warnings")
    func summerOnlySite() throws {
        let site = SyntheticSolarSite(planes: Self.south)
        let now = try #require(Calendar.current.date(from: DateComponents(year: 2026, month: 9, day: 15)))
        let (result, manual) = try Self.runPass(
            site: site,
            from: DateComponents(year: 2026, month: 6, day: 1),
            through: DateComponents(year: 2026, month: 6, day: 20),
            now: now)
        let report = SolarHealthClassifier.classify(result, manual: manual, now: now)

        let score = try #require(report.healthScore)
        #expect(score.isProvisional)
        #expect(score.baseline.seasonsCovered == 1)
        #expect(score.baseline.clearDays > 0)
        #expect(!score.isBelowBand)
        #expect(!report.allFindings.contains { $0.kind == .lowOutput })
    }
}
