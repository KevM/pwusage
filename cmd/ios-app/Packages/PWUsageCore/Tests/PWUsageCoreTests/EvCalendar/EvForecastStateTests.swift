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

    private func resolve(_ job: LoadProfile, _ state: EvForecastState) -> SmartShiftAnswerSource {
        SmartShiftAnswerSource.resolve(job: job, state: state, now: now)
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
}
