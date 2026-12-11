import Foundation
@testable import PWUsageCore
import Testing

@Suite("Smart Shift answer source")
struct EvForecastStateTests {
    private let now = EvFixtures.date("2026-12-10T12:00:00Z")
    private let future = "2026-12-10T20:00:00Z"
    private let past = "2026-12-10T10:00:00Z"

    private func snapshot(_ forecast: EvCalendarForecast, savedAt: String = "2026-12-10T11:00:00Z") -> EvPlanSnapshot {
        EvPlanSnapshot(forecast: forecast, trips: [], savedAt: EvFixtures.date(savedAt))
    }

    private func saved(_ plans: EvVehicleChargePlan...) -> EvPlanSnapshot {
        snapshot(EvFixtures.forecast(vehicles: plans))
    }

    private func loaded(_ plans: EvVehicleChargePlan...) -> EvForecastState {
        .loaded(EvFixtures.forecast(vehicles: plans))
    }

    private func resolve(
        _ job: LoadProfile, _ state: EvForecastState, refreshFailed: Bool = false
    ) -> SmartShiftAnswerSource {
        SmartShiftAnswerSource.resolve(job: job, state: state, now: now, refreshFailed: refreshFailed)
    }

    @Test("a non-car job never waits and always uses the estimate")
    func nonCar() {
        let job = LoadProfile(id: "dw", name: "Dishwasher", kind: .appliance, energyKwh: 1, durationHours: 2)
        #expect(resolve(job, .waiting(saved: nil)) == .estimate)
        #expect(resolve(job, .failed(saved: nil)) == .estimate)
        #expect(resolve(job, .unsupported) == .estimate)
        let forecast = EvFixtures.forecast(vehicles: [EvFixtures.plan(jobID: "dw", chargeEndAt: future)])
        #expect(resolve(job, .loaded(forecast)) == .estimate)
    }

    @Test("a car with a loaded plan that has a charge shows the plan")
    func loadedCharge() {
        let plan = EvFixtures.plan(jobID: "car-1", chargeEndAt: future)
        #expect(resolve(EvFixtures.car("car-1"), loaded(plan)) == .plan(plan))
    }

    @Test("covered, no_driving, insufficient_time and exceeds_capacity show the plan without a charge")
    func headlineStatuses() {
        for status in ["covered", "no_driving", "insufficient_time", "exceeds_capacity"] {
            let plan = EvFixtures.plan(jobID: "car-1", status: status)
            #expect(resolve(EvFixtures.car("car-1"), loaded(plan)) == .plan(plan), "\(status)")
        }
    }

    @Test("missing_efficiency and other statuses fall to the estimate")
    func otherStatus() {
        let plan = EvFixtures.plan(jobID: "car-1", status: "missing_efficiency")
        #expect(resolve(EvFixtures.car("car-1"), loaded(plan)) == .estimate)
    }

    @Test("a loaded forecast without calendars uses the estimate")
    func loadedNoCalendars() {
        let plan = EvFixtures.plan(jobID: "car-1", chargeEndAt: future)
        let forecast = EvFixtures.forecast(hasCalendars: false, vehicles: [plan])
        #expect(resolve(EvFixtures.car("car-1"), .loaded(forecast)) == .estimate)
    }

    @Test("a car missing from vehicles gets the estimate, never another car's plan")
    func missingCarNeverBorrows() {
        let other = EvFixtures.plan(jobID: "car-2", chargeEndAt: future)
        let forecast = EvFixtures.forecast(vehicles: [other])
        #expect(resolve(EvFixtures.car("car-1"), .loaded(forecast)) == .estimate)
        #expect(resolve(EvFixtures.car("car-1"), .failed(saved: snapshot(forecast))) == .estimate)
        #expect(resolve(EvFixtures.car("car-1"), .waiting(saved: snapshot(forecast))) == .waiting)
    }

    @Test("two cars each get their own plan")
    func twoCars() {
        let first = EvFixtures.plan(jobID: "car-1", chargeEndAt: future)
        let second = EvFixtures.plan(jobID: "car-2", status: "covered")
        let forecast = EvFixtures.forecast(vehicles: [first, second])
        #expect(resolve(EvFixtures.car("car-2"), .loaded(forecast)) == .plan(second))
        #expect(resolve(EvFixtures.car("car-1"), .loaded(forecast)) == .plan(first))
    }

    @Test("waiting with nothing saved waits")
    func waitingNothing() {
        #expect(resolve(EvFixtures.car("car-1"), .waiting(saved: nil)) == .waiting)
    }

    @Test("waiting with a usable saved plan shows it")
    func waitingUsable() {
        let plan = EvFixtures.plan(jobID: "car-1", chargeEndAt: future)
        #expect(resolve(EvFixtures.car("car-1"), .waiting(saved: saved(plan))) == .plan(plan))
    }

    @Test("waiting with an expired saved plan waits")
    func waitingExpired() {
        let plan = EvFixtures.plan(jobID: "car-1", chargeEndAt: past)
        #expect(resolve(EvFixtures.car("car-1"), .waiting(saved: saved(plan))) == .waiting)
    }

    @Test("waiting with a saved forecast without calendars uses the estimate at any age")
    func waitingSavedNoCalendars() {
        let forecast = EvFixtures.forecast(hasCalendars: false, vehicles: [])
        let old = snapshot(forecast, savedAt: "2026-01-01T00:00:00Z")
        #expect(resolve(EvFixtures.car("car-1"), .waiting(saved: old)) == .estimate)
        #expect(resolve(EvFixtures.car("car-1"), .waiting(saved: snapshot(forecast))) == .estimate)
    }

    @Test("waiting with a usable saved plan whose status is missing_efficiency uses the estimate")
    func waitingSavedMissingEfficiency() {
        let plan = EvFixtures.plan(jobID: "car-1", status: "missing_efficiency")
        let forecast = EvFixtures.forecast(vehicles: [plan])
        #expect(resolve(EvFixtures.car("car-1"), .waiting(saved: snapshot(forecast))) == .estimate)
    }

    @Test("unsupported uses the estimate")
    func unsupported() {
        #expect(resolve(EvFixtures.car("car-1"), .unsupported) == .estimate)
    }

    @Test("failed shows a usable saved plan, otherwise the estimate")
    func failed() {
        let usable = EvFixtures.plan(jobID: "car-1", chargeEndAt: future)
        let expired = EvFixtures.plan(jobID: "car-1", chargeEndAt: past)
        #expect(resolve(EvFixtures.car("car-1"), .failed(saved: saved(usable))) == .plan(usable))
        #expect(resolve(EvFixtures.car("car-1"), .failed(saved: saved(expired))) == .estimate)
        #expect(resolve(EvFixtures.car("car-1"), .failed(saved: nil)) == .estimate)
    }

    @Test("forecast is the loaded one, or the saved one")
    func forecastAccessor() {
        let forecast = EvFixtures.forecast(vehicles: [])
        #expect(EvForecastState.loaded(forecast).forecast == forecast)
        #expect(EvForecastState.waiting(saved: snapshot(forecast)).forecast == forecast)
        #expect(EvForecastState.failed(saved: snapshot(forecast)).forecast == forecast)
        #expect(EvForecastState.waiting(saved: nil).forecast == nil)
        #expect(EvForecastState.unsupported.forecast == nil)
    }

    // MARK: - A loaded plan expires like a saved one

    @Test("a loaded plan whose charge has ended waits for a new answer")
    func loadedEndedChargeWaits() {
        let plan = EvFixtures.plan(jobID: "car-1", chargeEndAt: past)
        #expect(resolve(EvFixtures.car("car-1"), loaded(plan)) == .waiting)
    }

    @Test("a loaded plan whose charge has ended falls to the estimate once the refresh failed")
    func loadedEndedChargeAfterFailedRefresh() {
        let plan = EvFixtures.plan(jobID: "car-1", chargeEndAt: past)
        #expect(resolve(EvFixtures.car("car-1"), loaded(plan), refreshFailed: true) == .estimate)
    }

    @Test("a loaded plan from yesterday with no charge waits, and one from today still shows")
    func loadedYesterdaysCoveredPlan() {
        let plan = EvFixtures.plan(jobID: "car-1", status: "covered")
        let yesterday = EvFixtures.forecast(vehicles: [plan], generatedAt: "2026-12-09T22:00:00Z")
        #expect(resolve(EvFixtures.car("car-1"), .loaded(yesterday)) == .waiting)
        #expect(resolve(EvFixtures.car("car-1"), .loaded(yesterday), refreshFailed: true) == .estimate)
        #expect(resolve(EvFixtures.car("car-1"), loaded(plan)) == .plan(plan))
    }

    @Test("a refresh failure changes nothing while the loaded plan is still good")
    func failedRefreshKeepsAGoodLoadedPlan() {
        let plan = EvFixtures.plan(jobID: "car-1", chargeEndAt: future)
        #expect(resolve(EvFixtures.car("car-1"), loaded(plan), refreshFailed: true) == .plan(plan))
    }

    @Test("an expired plan the page would not have shown anyway stays the estimate, never waiting")
    func expiredEstimateStaysEstimate() {
        let plan = EvFixtures.plan(jobID: "car-1", status: "missing_efficiency")
        let yesterday = EvFixtures.forecast(vehicles: [plan], generatedAt: "2026-12-09T22:00:00Z")
        #expect(resolve(EvFixtures.car("car-1"), .loaded(yesterday)) == .estimate)
        let other = EvFixtures.forecast(vehicles: [EvFixtures.plan(jobID: "car-2", chargeEndAt: past)])
        #expect(resolve(EvFixtures.car("car-1"), .loaded(other)) == .estimate)
    }

    @Test("a plan's expiry is its charge window's end, else the end of the day it was made")
    func planExpiry() {
        let charged = EvFixtures.forecast(vehicles: [EvFixtures.plan(jobID: "car-1", chargeEndAt: future)])
        #expect(charged.planExpiry(for: "car-1", savedAt: now) == EvFixtures.date(future))
        let covered = EvFixtures.forecast(
            timeZone: "America/Los_Angeles", vehicles: [EvFixtures.plan(jobID: "car-1", status: "covered")])
        // 12:00 UTC is 04:00 in Los Angeles; that day ends at 08:00 UTC the next day.
        #expect(covered.planExpiry(for: "car-1", savedAt: now) == EvFixtures.date("2026-12-11T08:00:00Z"))
        #expect(covered.planExpiry(for: "car-9", savedAt: now) == nil)
    }

    @Test("the latest plan that has run out is what a refetch answers, loaded or failed but never waiting")
    func latestExpiredPlan() {
        let ended = EvFixtures.plan(jobID: "car-1", chargeEndAt: past)
        let good = EvFixtures.plan(jobID: "car-2", chargeEndAt: future)
        #expect(loaded(ended, good).latestExpiredPlan(now: now) == EvFixtures.date(past))
        #expect(loaded(good).latestExpiredPlan(now: now) == nil)
        #expect(EvForecastState.failed(saved: saved(ended)).latestExpiredPlan(now: now) == EvFixtures.date(past))
        #expect(EvForecastState.waiting(saved: saved(ended)).latestExpiredPlan(now: now) == nil)
        #expect(EvForecastState.unsupported.latestExpiredPlan(now: now) == nil)
        // A plan the page would not show anyway never asks for a refetch.
        let hidden = EvFixtures.plan(jobID: "car-1", status: "missing_efficiency")
        let yesterday = EvFixtures.forecast(vehicles: [hidden], generatedAt: "2026-12-09T22:00:00Z")
        #expect(EvForecastState.loaded(yesterday).latestExpiredPlan(now: now) == nil)
    }

    @Test("the next expiry is the earliest one still ahead, over every car's plan the page would show")
    func nextPlanExpiry() {
        let soon = EvFixtures.plan(jobID: "car-1", chargeEndAt: "2026-12-10T13:00:00Z")
        let later = EvFixtures.plan(jobID: "car-2", chargeEndAt: "2026-12-10T20:00:00Z")
        let ended = EvFixtures.plan(jobID: "car-3", chargeEndAt: past)
        #expect(loaded(later, soon, ended).nextPlanExpiry(now: now) == EvFixtures.date("2026-12-10T13:00:00Z"))
        #expect(loaded(ended).nextPlanExpiry(now: now) == nil)
        #expect(EvForecastState.waiting(saved: saved(soon)).nextPlanExpiry(now: now)
            == EvFixtures.date("2026-12-10T13:00:00Z"))
        #expect(EvForecastState.waiting(saved: nil).nextPlanExpiry(now: now) == nil)
    }
}
