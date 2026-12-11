import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// The numbers the details sheet holds for a server charging plan: one group of rows per charge.
struct SmartShiftDetailsTests {
    typealias Base = SmartShiftPresentationTests

    static let locale = Locale(identifier: "en_US")
    static let zone = "America/Los_Angeles"

    /// 7:00 PM to 11:00 PM on Thu Dec 17 in Los Angeles (03:00 to 07:00 UTC on Dec 18).
    static func session(startAt: String = "2026-12-18T03:00:00Z", endAt: String = "2026-12-18T07:00:00Z",
                        exportCushionKwh: Double = 5, gridKwh: Double = 25) -> EvPlannedChargeSession {
        EvPlannedChargeSession(
            startAt: startAt, endAt: endAt, deadlineAt: endAt, wallKwh: 30, fromSocPct: 20.2,
            toSocPct: 79.6, periodName: "Off-Peak", estimatedCost: 3, baselineCost: 10.5, estimatedSavings: 7.5,
            usesExportCushion: exportCushionKwh > 0, exportCushionKwh: exportCushionKwh, gridKwh: gridKwh,
            coveredThroughDate: "2026-12-19")
    }

    static func plan(charge1: EvPlannedChargeSession? = nil,
                     charge2: EvPlannedChargeSession? = nil) -> EvVehicleChargePlan {
        EvVehicleChargePlan(
            vehicleJobId: "car", vehicleName: "Car", capacityKwh: 60, targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: EvVehicleCurrentSoc(socPct: 50, source: "estimate", confidence: "high",
                                              recordedAt: "2026-12-17T18:00:00Z"),
            status: "ok", total10DayWallKwh: 40, coveredDays: 10, dailyTotals: [],
            charge1: charge1, charge2: charge2)
    }

    static func details(_ plan: EvVehicleChargePlan, zone: String = zone) -> EvPlanDetails {
        EvPlanDetails(plan: plan, timeZoneID: zone, currencyCode: "USD", locale: locale)
    }

    /// `label: value` for each row, with the locale's spacing characters made plain.
    static func lines(_ charge: EvPlanDetails.Charge) -> [String] {
        charge.rows.map { "\($0.label): \(Base.normalized($0.value))" }
    }

    @Test func oneChargeListsEveryNumber() throws {
        let details = Self.details(Self.plan(charge1: Self.session()))
        let charge = try #require(details.charges.first)
        #expect(details.charges.count == 1)
        #expect(charge.title == "Charge")
        #expect(Self.lines(charge) == [
            "When: Thu, Dec 17, 7:00 PM – 11:00 PM",
            "Battery: 20% → 80%",
            "Energy: 30.0 kWh",
            "Rate period: Off-Peak",
            "Export cushion: 5.0 kWh",
            "From the grid: 25.0 kWh",
            "Cost: $3.00",
            "Charging right before your trip: $10.50"
        ])
    }

    @Test func twoChargesMakeTwoGroups() {
        let second = Self.session(startAt: "2026-12-19T03:00:00Z", endAt: "2026-12-19T05:00:00Z")
        let details = Self.details(Self.plan(charge1: Self.session(), charge2: second))
        #expect(details.charges.map(\.title) == ["First charge", "Next charge"])
        #expect(details.charges.map(\.id).count == Set(details.charges.map(\.id)).count)
        #expect(Self.lines(details.charges[1]).first == "When: Fri, Dec 18, 7:00 PM – 9:00 PM")
    }

    @Test func aPlanWithNoChargeHasNoGroups() {
        #expect(Self.details(Self.plan()).charges.isEmpty)
    }

    @Test func zeroRowsAreLeftOut() throws {
        let noCushion = Self.details(Self.plan(charge1: Self.session(exportCushionKwh: 0)))
        let labels = try #require(noCushion.charges.first).rows.map(\.label)
        #expect(!labels.contains("Export cushion"))
        #expect(labels.contains("From the grid"))

        let noGrid = Self.details(Self.plan(charge1: Self.session(gridKwh: 0)))
        let gridLabels = try #require(noGrid.charges.first).rows.map(\.label)
        #expect(gridLabels.contains("Export cushion"))
        #expect(!gridLabels.contains("From the grid"))
    }

    @Test func anAmountThatRoundsToZeroIsLeftOut() throws {
        let tiny = Self.details(Self.plan(charge1: Self.session(exportCushionKwh: 0.04)))
        let labels = try #require(tiny.charges.first).rows.map(\.label)
        #expect(!labels.contains("Export cushion"))
    }

    @Test func aChargePastMidnightNamesBothDays() throws {
        let late = Self.session(endAt: "2026-12-18T09:00:00Z")
        let charge = try #require(Self.details(Self.plan(charge1: late)).charges.first)
        #expect(Self.lines(charge).first == "When: Thu, Dec 17, 7:00 PM – Fri, Dec 18, 1:00 AM")
    }

    @Test func daysAndTimesFollowTheSiteZone() throws {
        // Still Dec 18 in UTC, but Dec 17 in Los Angeles; and an hour later in New York.
        let utc = try #require(Self.details(Self.plan(charge1: Self.session()), zone: "UTC").charges.first)
        #expect(Self.lines(utc).first == "When: Fri, Dec 18, 3:00 AM – 7:00 AM")
        let newYork = try #require(Self.details(Self.plan(charge1: Self.session()), zone: "America/New_York")
            .charges.first)
        #expect(Self.lines(newYork).first == "When: Thu, Dec 17, 10:00 PM – Fri, Dec 18, 2:00 AM")
    }

    @Test func currencyFollowsTheSiteCurrency() throws {
        let euro = EvPlanDetails(plan: Self.plan(charge1: Self.session()), timeZoneID: Self.zone,
                                 currencyCode: "EUR", locale: Self.locale)
        let cost = try #require(euro.charges.first?.rows.first { $0.label == "Cost" })
        #expect(cost.value == "€3.00")
    }

    // MARK: - Footer

    @Test func calendarSyncReadsInTheSiteZone() {
        let line = SmartShiftDetailsFooter.calendarSyncLine(
            "2026-12-10T22:03:00Z", timeZoneID: Self.zone, locale: Self.locale)
        #expect(line.map(Base.normalized) == "Calendar last synced Dec 10, 2026 at 2:03 PM")
    }

    @Test func calendarSyncIsLeftOutWithoutADate() {
        #expect(SmartShiftDetailsFooter.calendarSyncLine(nil, timeZoneID: Self.zone, locale: Self.locale) == nil)
        #expect(SmartShiftDetailsFooter.calendarSyncLine("soon", timeZoneID: Self.zone, locale: Self.locale) == nil)
    }
}
