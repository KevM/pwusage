import Foundation
@testable import PWUsageCore
import Testing

@Suite("Bill Outlook")
struct BillOutlookTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func bucket(_ kwh: Double, buy: Double = 0.3) -> BillOutlookBucket {
        .init(tariffName: "Utility", periodName: "Peak", netGridKwh: kwh, buyRate: buy, sellRate: 0.04)
    }
    func history(complete: Bool = true) -> BillOutlookHistory {
        .init(points: [.init(date: now, buckets: [bucket(10)], complete: complete,
                             estimatedCost: 3,
                             periods: [.init(tariffName: "Utility", periodName: "Peak", netGridKwh: 10)])],
              observedThrough: now, complete: complete,
              tariffTimeline: [.init(start: now, end: now.addingTimeInterval(86400), periodKey: "peak", name: "Peak",
                                     buyRate: 0.3, sellRate: 0.04, tariffName: "Utility", periodName: "Peak")])
    }
    func context(grid: Double = 1) -> LoadTimingForecastEstimator.PlanningContext {
        .init(timeZone: "UTC", slots: stride(from: 0, to: 1440, by: 30).map {
            .init(localMinute: $0, homeKw: 1, batteryNetChargeKw: 0, gridNetExportKw: grid)
        }, asOf: now)
    }
    @Test func solarBlockIncludesIntervalsBeforeNowWithoutGridHistory() {
        let pattern = LoadTimingForecastEstimator.PlanningContext(timeZone: "UTC", slots: context().slots.map {
            .init(localMinute: $0.localMinute, homeKw: 1, batteryNetChargeKw: 0)
        }, asOf: now)
        let solar = [
            SolarForecastInterval(periodStart: now, periodEnd: now.addingTimeInterval(600), powerKw: 3),
            SolarForecastInterval(periodStart: now.addingTimeInterval(600),
                                  periodEnd: now.addingTimeInterval(3600), powerKw: 3)]
        let result = BillOutlook.evaluate(history: history(), context: pattern, forecast: solar,
                                          now: now.addingTimeInterval(900), cycleEnd: now.addingTimeInterval(3600))
        #expect(result.points.last?.date == now.addingTimeInterval(3600))
        #expect(result.usesSolar)
        #expect(!result.usesHistory)
    }
    @Test func projectionReportsTheDataItActuallyUsed() {
        let futureSolar = [SolarForecastInterval(periodStart: now.addingTimeInterval(3600),
                                                 periodEnd: now.addingTimeInterval(7200), powerKw: 5)]
        let result = BillOutlook.evaluate(history: history(), context: context(), forecast: futureSolar, now: now,
                                          cycleEnd: now.addingTimeInterval(7200))
        #expect(!result.points.isEmpty)
        #expect(!result.usesSolar)
        #expect(result.usesHistory)
    }
    @Test func solarWithoutGridHistoryKeepsThirtyMinuteObservationLimit() {
        let pattern = LoadTimingForecastEstimator.PlanningContext(timeZone: "UTC", slots: context().slots.map {
            .init(localMinute: $0.localMinute, homeKw: 1, batteryNetChargeKw: 0)
        }, asOf: now)
        let solar = [SolarForecastInterval(periodStart: now, periodEnd: now.addingTimeInterval(86400), powerKw: 3)]
        let later = now.addingTimeInterval(45 * 60)
        #expect(BillOutlook.evaluate(history: history(), context: pattern, forecast: solar, now: later,
                                     cycleEnd: now.addingTimeInterval(86400)).points.isEmpty)
        #expect(!BillOutlook.evaluate(history: history(), context: context(), forecast: solar, now: later,
                                      cycleEnd: now.addingTimeInterval(86400)).points.isEmpty)
    }
    @Test func gridHistoryExtendsTheObservationLimitToSixtyMinutes() {
        let solar = [SolarForecastInterval(periodStart: now, periodEnd: now.addingTimeInterval(86400), powerKw: 3)]
        let evaluate = { (later: Date) in
            BillOutlook.evaluate(history: history(), context: context(), forecast: solar, now: later,
                                 cycleEnd: now.addingTimeInterval(86400)).points
        }
        #expect(!evaluate(now.addingTimeInterval(55 * 60)).isEmpty)
        #expect(evaluate(now.addingTimeInterval(70 * 60)).isEmpty)
    }
    private func shiftPoint(cushionKwh: Double, gapBuy: Double, gapPlan: String = "PlanA")
        -> (point: BillOutlookPoint, remaining: [BillOutlookTariff]) {
        let buckets: [BillOutlookBucket] = [
            .init(tariffName: "PlanA", periodName: "Off-Peak", netGridKwh: -cushionKwh, buyRate: 0.15, sellRate: 0.05),
            .init(tariffName: gapPlan, periodName: "Peak", netGridKwh: 10, buyRate: gapBuy, sellRate: 0.05)
        ]
        let point = BillOutlookPoint(
            date: now, buckets: buckets, complete: true, estimatedCost: BillOutlook.cost(buckets),
            periods: buckets.map { .init(tariffName: $0.tariffName, periodName: $0.periodName,
                                         netGridKwh: $0.netGridKwh) }
        )
        let remaining: [BillOutlookTariff] = [
            .init(start: now, end: now.addingTimeInterval(3600), periodKey: "off-peak", name: "Off-Peak",
                  buyRate: 0.15, sellRate: 0.05, tariffName: "PlanA", periodName: "Off-Peak"),
            .init(start: now.addingTimeInterval(3600), end: now.addingTimeInterval(7200), periodKey: "peak",
                  name: "Peak", buyRate: gapBuy, sellRate: 0.05, tariffName: gapPlan, periodName: "Peak")
        ]
        return (point, remaining)
    }
    @Test func bestShiftNeedsTwentyFiveCentsOfSavings() throws {
        // 1 kWh × (0.20 − 0.05) = 0.15, below the minimum.
        let below = shiftPoint(cushionKwh: 1, gapBuy: 0.2)
        #expect(BillOutlook.bestShift(projected: below.point, remaining: below.remaining) == nil)
        // 1 kWh × (0.30 − 0.05) = 0.25, exactly the minimum.
        let minimum = shiftPoint(cushionKwh: 1, gapBuy: 0.3)
        let shift = try #require(BillOutlook.bestShift(projected: minimum.point, remaining: minimum.remaining))
        #expect(abs(shift.energyKwh - 1) < 0.000001)
        #expect(abs(shift.savings - 0.25) < 0.000001)
        #expect(shift.cushion.periodName == "Off-Peak")
        #expect(shift.gap.periodName == "Peak")
    }
    @Test func bestShiftStaysWithinOnePlanAndRemainingPeriods() {
        let otherPlan = shiftPoint(cushionKwh: 5, gapBuy: 0.55, gapPlan: "PlanB")
        #expect(BillOutlook.bestShift(projected: otherPlan.point, remaining: otherPlan.remaining) == nil)
        let ended = shiftPoint(cushionKwh: 5, gapBuy: 0.55)
        #expect(BillOutlook.bestShift(projected: ended.point, remaining: Array(ended.remaining.dropFirst())) == nil)
    }
    @Test func matchesCanonicalServerPricingFixtures() throws {
        struct Fixture: Decodable { let name: String; let buckets: [BillOutlookBucket]; let expectedCost: Double }
        // Use the same fixture as the server pricing tests.
        let fixturePath = "../../../../../../next-app/src/lib/test-support/bill-outlook-fixtures.json"
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent(fixturePath)
        let fixtures = try JSONDecoder().decode([Fixture].self, from: Data(contentsOf: url))
        for fixture in fixtures {
            #expect(abs(BillOutlook.cost(fixture.buckets) - fixture.expectedCost) < 0.0000001, "\(fixture.name)")
        }
    }
    @Test func projectsHistoryWithoutAJobAndStartsAfterMeasuredInterval() throws {
        let result = BillOutlook.evaluate(history: history(), context: context(), forecast: [], now: now,
                                          cycleEnd: now.addingTimeInterval(86400)).points
        let end = try #require(result.last)
        #expect(end.date == now.addingTimeInterval(86400))
        #expect(abs(end.periods[0].netGridKwh - (-14)) < 0.000001)
        #expect(abs(end.estimatedCost - (-0.56)) < 0.000001)
    }
    @Test func missingHistoryAndStaleContextDoNotInventProjection() {
        #expect(BillOutlook.evaluate(history: history(complete: false), context: context(), forecast: [], now: now,
                                     cycleEnd: now.addingTimeInterval(86400)).points.isEmpty)
        #expect(BillOutlook.evaluate(history: history(), context: context(), forecast: [],
                                     now: now.addingTimeInterval(90000),
                                     cycleEnd: now.addingTimeInterval(172800)).points.isEmpty)
    }
    @Test func anInProgressSampleAloneIsNotAProjection() {
        let empty = LoadTimingForecastEstimator.PlanningContext(timeZone: "UTC", slots: [], asOf: now)
        let result = BillOutlook.evaluate(history: history(), context: empty, forecast: [],
                                          now: now.addingTimeInterval(-240),
                                          cycleEnd: now.addingTimeInterval(86400)).points
        #expect(result.isEmpty)
    }
    @Test func solarUsesTypicalHomeFlowThenFallsBackToGridHistory() throws {
        let forecast = [SolarForecastInterval(periodStart: now, periodEnd: now.addingTimeInterval(3600), powerKw: 5)]
        let result = BillOutlook.evaluate(history: history(), context: context(), forecast: forecast, now: now,
                                          cycleEnd: now.addingTimeInterval(7200)).points
        let end = try #require(result.last)
        #expect(abs(end.periods[0].netGridKwh - 5) < 0.000001)
    }
    @Test func rateChangesKeepHistoricalPricingAndReachCycleEnd() throws {
        var history = history()
        history.tariffTimeline = [
            .init(start: now, end: now.addingTimeInterval(3600), periodKey: "peak", name: "Peak", buyRate: 0.3,
                  sellRate: 0.04, tariffName: "Utility", periodName: "Peak"),
            .init(start: now.addingTimeInterval(3600), end: now.addingTimeInterval(7200), periodKey: "peak",
                  name: "Peak", buyRate: 0.6, sellRate: 0.04, tariffName: "Utility", periodName: "Peak")]
        let end = try #require(BillOutlook.evaluate(history: history, context: context(grid: -1), forecast: [],
                                                    now: now, cycleEnd: now.addingTimeInterval(7200)).points.last)
        #expect(end.date == now.addingTimeInterval(7200))
        #expect(abs(end.estimatedCost - 3.9) < 0.000001)
    }

    private func evaluateDST(start: Date, end: Date, zone: SiteTimeZone) -> BillOutlook.ProjectionResult {
        let observedAt = start.addingTimeInterval(600)
        let dstHistory = BillOutlookHistory(
            points: [.init(
                date: observedAt,
                buckets: [bucket(10)],
                complete: true,
                estimatedCost: 3,
                periods: [.init(tariffName: "Utility", periodName: "Peak", netGridKwh: 10)]
            )],
            observedThrough: observedAt,
            complete: true,
            tariffTimeline: [.init(
                start: observedAt, end: end, periodKey: "peak", name: "Peak",
                buyRate: 0.3, sellRate: 0.04, tariffName: "Utility", periodName: "Peak"
            )]
        )
        let dstContext = LoadTimingForecastEstimator.PlanningContext(
            timeZone: zone.identifier,
            slots: stride(from: 0, to: 1440, by: 30).map {
                .init(localMinute: $0, homeKw: 1, batteryNetChargeKw: 0, gridNetExportKw: -1)
            },
            asOf: observedAt
        )
        return BillOutlook.evaluate(.init(
            history: dstHistory,
            context: dstContext,
            forecast: [],
            now: observedAt,
            cycleEnd: end,
            siteTimeZone: zone
        ))
    }

    @Test func evaluatesAcrossSpringDSTWithSiteTimeZone() {
        // America/Los_Angeles spring-forward: 2026-03-08 02:00 PST -> 03:00 PDT (10:00Z).
        let springStart = Date(timeIntervalSince1970: 1_772_956_800) // 2026-03-08 00:00 PST (08:00Z)
        let springEnd = Date(timeIntervalSince1970: 1_773_126_000) // 2026-03-10 00:00 PDT (07:00Z)
        let springZone = SiteTimeZone(
            identifier: "America/Los_Angeles",
            initialOffsetSeconds: -8 * 3600,
            transitions: [.init(atEpochSeconds: 1_772_964_000, offsetSeconds: -7 * 3600)]
        )
        let springResult = evaluateDST(start: springStart, end: springEnd, zone: springZone)
        // Midnight 2026-03-09 PDT is 2026-03-09T07:00:00Z (23h after 2026-03-08T08:00:00Z).
        #expect(springResult.points.map(\.date) == [
            springStart.addingTimeInterval(600),
            Date(timeIntervalSince1970: 1_773_039_600), // 2026-03-09 00:00 PDT
            springEnd
        ])
        #expect(springResult.usesHistory)
        #expect(!springResult.usesSolar)
    }

    @Test func evaluatesAcrossFallDSTWithSiteTimeZone() {
        // America/Los_Angeles fall-back: 2026-11-01 02:00 PDT -> 01:00 PST (09:00Z).
        let fallStart = Date(timeIntervalSince1970: 1_793_516_400) // 2026-11-01 00:00 PDT (07:00Z)
        let fallEnd = Date(timeIntervalSince1970: 1_793_692_800) // 2026-11-03 00:00 PST (08:00Z)
        let fallZone = SiteTimeZone(
            identifier: "America/Los_Angeles",
            initialOffsetSeconds: -7 * 3600,
            transitions: [.init(atEpochSeconds: 1_793_523_600, offsetSeconds: -8 * 3600)]
        )
        let fallResult = evaluateDST(start: fallStart, end: fallEnd, zone: fallZone)
        #expect(fallResult.points.map(\.date) == [
            fallStart.addingTimeInterval(600),
            Date(timeIntervalSince1970: 1_793_606_400), // 2026-11-02 00:00 PST
            fallEnd
        ])
    }

    @Test func billOutlookShiftCodableRoundTrip() throws {
        let cushion = BillOutlookTariff(
            start: now, end: now.addingTimeInterval(3600), periodKey: "off-peak",
            name: "Off-Peak", buyRate: 0.15, sellRate: 0.05, tariffName: "Utility", periodName: "Off-Peak"
        )
        let gap = BillOutlookTariff(
            start: now.addingTimeInterval(3600), end: now.addingTimeInterval(7200), periodKey: "peak",
            name: "Peak", buyRate: 0.55, sellRate: 0.08, tariffName: "Utility", periodName: "Peak"
        )
        let shift = BillOutlookShift(cushion: cushion, gap: gap, energyKwh: 12.5, savings: 6.25)
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .secondsSince1970
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .secondsSince1970
        let encoded = try encoder.encode(shift)
        let decoded = try decoder.decode(BillOutlookShift.self, from: encoded)
        #expect(decoded == shift)
    }
}
