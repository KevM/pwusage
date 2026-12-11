import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

struct SmartShiftBatteryPlanTests {
    static let madeAt = "2026-12-10T01:00:00Z"
    let before = EvPlanFixtures.date("2026-12-10T02:00:00Z")
    let after = EvPlanFixtures.date("2026-12-11T09:00:00Z")

    func plan(jobID: String = "car-1", source: String) -> EvVehicleChargePlan {
        EvVehicleChargePlan(
            vehicleJobId: jobID, vehicleName: "Car", capacityKwh: 75, targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: EvVehicleCurrentSoc(
                socPct: 55, source: source, confidence: "estimated", recordedAt: Self.madeAt),
            status: "covered", total10DayWallKwh: 0, coveredDays: 10, dailyTotals: [], charge1: nil)
    }

    func forecast(_ plans: [EvVehicleChargePlan]) -> EvCalendarForecast {
        EvPlanFixtures.forecast(generatedAt: Self.madeAt, vehicles: plans)
    }

    @Test func aCurrentPlanOfThisCarIsUsed() {
        let found = SmartShiftBatteryLevel.serverPlan(
            in: forecast([plan(source: "manual")]), jobID: "car-1", now: before)
        #expect(found?.vehicleJobId == "car-1")
    }

    @Test func anExpiredEstimateIsKeptBecauseItIsNewerThanTheSavedLevel() {
        let found = SmartShiftBatteryLevel.serverPlan(
            in: forecast([plan(source: "estimate")]), jobID: "car-1", now: after)
        #expect(found?.estimatedSoc.socPct == 55)
    }

    @Test func anExpiredManualLevelIsTheSavedLevelAndIsDropped() {
        #expect(SmartShiftBatteryLevel.serverPlan(
            in: forecast([plan(source: "manual")]), jobID: "car-1", now: after) == nil)
    }

    @Test func anEstimateOlderThanTheOwnersEditIsDropped() {
        let made = forecast([plan(source: "estimate")])
        #expect(SmartShiftBatteryLevel.serverPlan(
            in: made, jobID: "car-1", now: after, predatingEdit: Self.madeAt) == nil)
        #expect(SmartShiftBatteryLevel.serverPlan(
            in: made, jobID: "car-1", now: after, predatingEdit: "2026-12-09T00:00:00Z")?.vehicleJobId == "car-1")
    }

    @Test func aCurrentPlanOlderThanTheOwnersEditIsDropped() {
        let made = forecast([plan(source: "manual")])
        #expect(SmartShiftBatteryLevel.serverPlan(
            in: made, jobID: "car-1", now: before, predatingEdit: Self.madeAt) == nil)
    }

    @Test func neverAnotherCarsPlanOrNoForecast() {
        let other = forecast([plan(jobID: "car-2", source: "estimate")])
        #expect(SmartShiftBatteryLevel.serverPlan(in: other, jobID: "car-1", now: before) == nil)
        #expect(SmartShiftBatteryLevel.serverPlan(in: nil, jobID: "car-1", now: before) == nil)
    }
}

struct SmartShiftExpiryWatchTests {
    let state = EvForecastState.loaded(EvPlanFixtures.forecast(
        vehicles: [EvPlanFixtures.plan(jobID: "car-1", chargeEndAt: "2026-12-10T10:00:00Z")]))

    func watch(selected: Bool = true, at iso: String) -> SmartShiftExpiryWatch {
        SmartShiftExpiryWatch(state: state, isSelected: selected, now: EvPlanFixtures.date(iso))
    }

    @Test func theKeyHoldsStillUntilThePlanRunsOut() {
        let early = watch(at: "2026-12-10T02:00:00Z")
        #expect(early == watch(at: "2026-12-10T03:00:00Z"), "a redraw before the end must not restart the wait")
        #expect(early.next == EvPlanFixtures.date("2026-12-10T10:00:00Z"))
        #expect(early.expired == nil)
    }

    @Test func aPlanThatRanOutIsFlaggedWhateverTheContent() {
        let ran = watch(at: "2026-12-10T10:00:01Z")
        #expect(ran.expired == EvPlanFixtures.date("2026-12-10T10:00:00Z"))
        #expect(ran.next == nil)
    }

    @Test func aPageOutOfViewWatchesNothingUntilItIsSelected() {
        let hidden = watch(selected: false, at: "2026-12-10T11:00:00Z")
        #expect(hidden.expired == nil && hidden.next == nil)
    }
}

struct SmartShiftScreenRouteTests {
    @Test func theLoadingPageIsOnlyForWhatIsStillComing() {
        func route(bill: Bool, unavailable: Bool) -> SmartShiftScreenRoute {
            SmartShiftScreenRoute.resolve(
                jobsUnavailable: false, jobsLoading: false, hasJob: true, hasPass: bill, billUnavailable: unavailable)
        }
        #expect(route(bill: false, unavailable: false) == .loading)
        #expect(route(bill: false, unavailable: true) == .noResponse)
        #expect(route(bill: true, unavailable: true) == .page)
        #expect(SmartShiftScreenRoute.resolve(
            jobsUnavailable: true, jobsLoading: true, hasJob: false, hasPass: false, billUnavailable: true)
            == .jobsUnavailable)
        #expect(SmartShiftScreenRoute.resolve(
            jobsUnavailable: false, jobsLoading: true, hasJob: false, hasPass: false, billUnavailable: true)
            == .loading)
        #expect(SmartShiftScreenRoute.resolve(
            jobsUnavailable: false, jobsLoading: false, hasJob: false, hasPass: false, billUnavailable: true)
            == .noJobs)
    }
}
