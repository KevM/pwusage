import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// The title menu's items, and the pricing that feeds them: every job is priced, whichever one is open.
struct SmartShiftTitleMenuTests {
    typealias Base = SmartShiftPresentationTests

    static let pump = LoadProfile(id: "pump", name: "Pool pump", kind: .custom, energyKwh: 14, durationHours: 5.9)
    static let washer = LoadProfile(id: "washer", name: "Washer", kind: .custom, energyKwh: 2, durationHours: 1,
                                    symbol: "washer.fill")
    static let car = LoadProfile(id: "car", name: "Ioniq 5", kind: .car, energyKwh: 0, durationHours: 0,
                                 carSettings: CarLoadSettings(capacityKwh: 60, initialStateOfCharge: 20,
                                                              targetStateOfCharge: 80, chargingLevel: .level2))

    // MARK: - Items

    @Test func itemsKeepTheHomesOrderAndCarryEachMenuLine() {
        let answers = [
            "washer": SmartShiftAnswer(headline: "Start now", menuLine: "Now"),
            "pump": SmartShiftAnswer(headline: "Start tomorrow at 8:00 AM", menuLine: "Tomorrow 8:00 AM")
        ]
        let items = SmartShiftTitleMenu.items(jobs: [Self.washer, Self.pump, Self.car], answers: answers)
        #expect(items.map(\.id) == ["washer", "pump", "car"])
        #expect(items.map(\.name) == ["Washer", "Pool pump", "Ioniq 5"])
        #expect(items.map(\.answer) == ["Now", "Tomorrow 8:00 AM", nil])
        #expect(items.map(\.symbol) == [JobGlyphs.symbol(for: Self.washer), JobGlyphs.symbol(for: Self.pump),
                                        JobGlyphs.symbol(for: Self.car)])
    }

    @Test func aBlockedAnswerHasNoSecondLine() {
        let answers = ["pump": SmartShiftAnswer.blocked("Add a rate plan so Smart Shift can compare costs.")]
        #expect(SmartShiftTitleMenu.items(jobs: [Self.pump], answers: answers).map(\.answer) == [nil])
    }

    @Test func oneJobIsAPlainTitleAndNoneIsSmartShift() {
        let one = SmartShiftTitleMenu.items(jobs: [Self.pump], answers: [:])
        #expect(SmartShiftTitleMenu.plainTitle(jobs: one) == "Pool pump")
        #expect(SmartShiftTitleMenu.plainTitle(jobs: []) == "Smart Shift")
        let two = SmartShiftTitleMenu.items(jobs: [Self.pump, Self.washer], answers: [:])
        #expect(SmartShiftTitleMenu.plainTitle(jobs: two) == nil)
    }

    // MARK: - Pricing every job

    typealias Estimator = LoadTimingForecastEstimator

    static func pricing(
        state: EvForecastState = .unsupported, refreshUnavailable: Bool = false,
        forecast: ForecastAvailability = .ready, blocked: Set<String> = [], now: Date = Base.now
    ) -> SmartShiftJobPricing {
        SmartShiftJobPricing(
            evaluate: { job in
                let result = blocked.contains(job.id)
                    ? Estimator.Result(comparison: nil, unavailableReason: .staleBalance)
                    : Estimator.Result(comparison: SmartShiftAnswerTests.comparison(start: Base.at(40.5)),
                                       unavailableReason: nil)
                return SmartShiftEvaluation(result: result, forecast: forecast)
            },
            screen: .init(timing: Base.timing(), now: Base.now, billingCycleEnd: Base.at(24 * 20),
                          currencyCode: "USD", timeZone: "UTC"),
            refreshUnavailable: refreshUnavailable, forecastState: state, now: now)
    }

    @Test func everyJobIsPricedEvenWhenTheOpenOneIsBlocked() throws {
        let priced = Self.pricing(blocked: ["pump"]).priceAll([Self.pump, Self.washer])
        let pump = try #require(priced["pump"]?.answer)
        #expect(pump.headline == SmartShiftAnswer.cannotCompareHeadline)
        #expect(pump.menuLine == nil)
        let washer = try #require(priced["washer"]?.answer)
        #expect(washer.menuLine.map(Base.normalized) == "Tomorrow 4:30 PM")
        let items = SmartShiftTitleMenu.items(
            jobs: [Self.pump, Self.washer], answers: priced.compactMapValues(\.answer))
        #expect(items.map { $0.answer.map(Base.normalized) } == [nil, "Tomorrow 4:30 PM"])
    }

    @Test func aJobWhoseForecastIsLoadingHasNoAnswerYet() {
        let priced = Self.pricing(forecast: .loading).price(Self.pump)
        #expect(priced.answer == nil)
        #expect(priced.source == .estimate)
    }

    // MARK: - Cars and their plans

    static let planned = EvPlanFixtures.plan(jobID: "car", chargeEndAt: "2099-01-01T06:00:00Z")
    static let otherPlanned = EvPlanFixtures.plan(jobID: "other", chargeEndAt: "2099-01-01T06:00:00Z")
    static let loaded = EvForecastState.loaded(EvPlanFixtures.forecast(vehicles: [planned]))

    @Test func aCarShowsItsOwnServerPlan() {
        let priced = Self.pricing(state: Self.loaded).price(Self.car)
        #expect(priced.source == .plan(Self.planned))
        #expect(priced.answer?.headline.hasPrefix("Plug in") == true)
        #expect(priced.answer?.detail?.hasPrefix("Covers your trips through") == true)
    }

    @Test func aCarNeverBorrowsAnotherCarsPlan() {
        let state = EvForecastState.loaded(EvPlanFixtures.forecast(vehicles: [Self.otherPlanned]))
        let priced = Self.pricing(state: state).price(Self.car)
        #expect(priced.source == .estimate)
        #expect(priced.answer.map { Base.normalized($0.headline) } == "Plug in tomorrow at 4:30 PM")
    }

    @Test func aCarWaitsWhileNothingIsKnown() {
        let priced = Self.pricing(state: .waiting(saved: nil)).price(Self.car)
        #expect(priced.source == .waiting)
        #expect(priced.answer == nil)
    }

    @Test func otherJobsNeverWaitForTheCalendar() {
        let priced = Self.pricing(state: .waiting(saved: nil)).price(Self.pump)
        #expect(priced.source == .estimate)
        #expect(priced.answer != nil)
    }

    @Test func aFailedLoadKeepsAUsableSavedPlan() {
        let saved = EvPlanSnapshot(forecast: EvPlanFixtures.forecast(vehicles: [Self.planned]), trips: [],
                                   savedAt: Base.now)
        let priced = Self.pricing(state: .failed(saved: saved)).price(Self.car)
        #expect(priced.source == .plan(Self.planned))
    }

    @Test func aFailedLoadWithNothingUsableFallsBackToTheEstimate() {
        #expect(Self.pricing(state: .failed(saved: nil)).price(Self.car).source == .estimate)
    }

    @Test func aCarsPlanAnswerIsPricedForTheMenuToo() {
        let priced = Self.pricing(state: Self.loaded).priceAll([Self.pump, Self.car])
        #expect(priced["car"]?.answer?.menuLine != nil)
        #expect(priced["pump"]?.source == .estimate)
    }

    // MARK: - The on-device estimate runs only where it is used

    /// Counts which jobs the estimator is asked about.
    final class EvaluationLog {
        var jobIDs: [String] = []
    }

    static func countingPricing(state: EvForecastState, trips: [EvSavedTrip] = [], tripsAreKnown: Bool = true,
                                log: EvaluationLog)
        -> SmartShiftJobPricing {
        var pricing = Self.pricing(state: state)
        let inner = pricing.evaluate
        pricing = SmartShiftJobPricing(
            evaluate: { job in
                log.jobIDs.append(job.id)
                return inner(job)
            },
            screen: pricing.screen, refreshUnavailable: false, forecastState: state, now: Base.now, evTrips: trips,
            tripsAreKnown: tripsAreKnown)
        return pricing
    }

    @Test func aCarShowingAServerPlanIsNotEstimatedOnDevice() {
        let log = EvaluationLog()
        let priced = Self.countingPricing(state: Self.loaded, log: log).priceAll([Self.car, Self.pump])
        #expect(priced["car"]?.source == .plan(Self.planned))
        #expect(priced["car"]?.evaluation == nil)
        #expect(priced["car"]?.answer != nil)
        #expect(priced["pump"]?.evaluation != nil)
        #expect(log.jobIDs == ["pump"])
    }

    @Test func aWaitingCarIsNotEstimatedEither() {
        let log = EvaluationLog()
        _ = Self.countingPricing(state: .waiting(saved: nil), log: log).price(Self.car)
        #expect(log.jobIDs.isEmpty)
    }

    @Test func aCarOnTheEstimateIsEstimatedOnce() {
        let log = EvaluationLog()
        let priced = Self.countingPricing(state: .failed(saved: nil), log: log).price(Self.car)
        #expect(priced.source == .estimate)
        #expect(priced.evaluation != nil)
        #expect(log.jobIDs == ["car"])
    }

    // MARK: - No driving, with trips we couldn't place

    static func trip(_ hash: String, skip: String?) -> EvSavedTrip {
        EvSavedTrip(EvTripForecast(
            id: 1, subscriptionId: "sub", vehicleJobId: "car", eventUidHash: hash, date: "2099-01-02",
            startAt: "2099-01-02T15:00:00Z", endAt: "2099-01-02T16:00:00Z", displayTitle: "Dentist",
            distanceMiles: nil, estimatedWallKwh: nil, chainedFromPrevious: false, excluded: false,
            skipReason: skip))
    }

    @Test func noDrivingWithUnplacedTripsSaysSo() {
        let plan = EvPlanFixtures.plan(jobID: "car")
        let state = EvForecastState.loaded(EvPlanFixtures.forecast(
            generatedAt: Date.ISO8601FormatStyle().format(Base.now), vehicles: [noDriving(plan)]))
        let log = EvaluationLog()
        let unplaced = Self.countingPricing(
            state: state, trips: [Self.trip("a", skip: "location_not_found")], log: log).price(Self.car)
        #expect(unplaced.answer?.detail == "We couldn't find locations for your trips")
        let none = Self.countingPricing(state: state, trips: [], log: log).price(Self.car)
        #expect(none.answer?.detail == "Nothing on your calendar for the next 10 days")
        let skippedForAnotherReason = Self.countingPricing(
            state: state, trips: [Self.trip("a", skip: "ignored_location")], log: log).price(Self.car)
        #expect(skippedForAnotherReason.answer?.detail == "Nothing on your calendar for the next 10 days")
    }

    @Test func noDrivingSaysNothingAboutTheCalendarUntilTripsHaveLoaded() {
        let plan = EvPlanFixtures.plan(jobID: "car")
        let state = EvForecastState.loaded(EvPlanFixtures.forecast(
            generatedAt: Date.ISO8601FormatStyle().format(Base.now), vehicles: [noDriving(plan)]))
        let unknown = Self.countingPricing(state: state, tripsAreKnown: false, log: EvaluationLog()).price(Self.car)
        #expect(unknown.answer?.headline == "No trips planned")
        #expect(unknown.answer?.detail == nil, "not 'nothing on your calendar' before trips have loaded")
        let unplaced = Self.countingPricing(
            state: state, trips: [Self.trip("a", skip: "location_not_found")], tripsAreKnown: false,
            log: EvaluationLog()).price(Self.car)
        #expect(unplaced.answer?.detail == "We couldn't find locations for your trips")
    }

    private func noDriving(_ plan: EvVehicleChargePlan) -> EvVehicleChargePlan {
        EvVehicleChargePlan(
            vehicleJobId: plan.vehicleJobId, vehicleName: plan.vehicleName, capacityKwh: plan.capacityKwh,
            targetStateOfCharge: plan.targetStateOfCharge, comfortFloorPct: plan.comfortFloorPct,
            estimatedSoc: plan.estimatedSoc, status: "no_driving", total10DayWallKwh: 0, coveredDays: 10,
            dailyTotals: [], charge1: nil)
    }
}
