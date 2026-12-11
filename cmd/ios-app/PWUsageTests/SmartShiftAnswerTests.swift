import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// The Smart Shift page's copy, one test per row of the spec's "Answer copy" tables.
struct SmartShiftAnswerTests {
    typealias Estimator = LoadTimingForecastEstimator
    typealias Base = SmartShiftPresentationTests

    static let locale = Locale(identifier: "en_US")
    static let zone = "America/Los_Angeles"
    /// Thu Dec 17 2026, 10:00 in Los Angeles (18:00 UTC).
    static let now = Date(timeIntervalSince1970: 1_797_530_400)

    static func normalized(_ text: String?) -> String? { text.map(Base.normalized) }

    // MARK: - Server plan

    /// An ISO time `days` site-days after `now` at the given Los Angeles hour.
    static func iso(days: Int, hour: Int) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: zone) ?? .gmt
        let day = calendar.date(byAdding: .day, value: days, to: calendar.startOfDay(for: now)) ?? now
        let date = calendar.date(bySettingHour: hour, minute: 0, second: 0, of: day) ?? now
        return Date.ISO8601FormatStyle().format(date)
    }

    static func session(startAt: String, endAt: String? = nil, savings: Double = 7.56) -> EvPlannedChargeSession {
        EvPlannedChargeSession(
            startAt: startAt, endAt: endAt ?? startAt, deadlineAt: startAt, wallKwh: 30, fromSocPct: 20,
            toSocPct: 80, periodName: "Off-Peak", estimatedCost: 3, baselineCost: 10, estimatedSavings: savings,
            usesExportCushion: true, exportCushionKwh: 5, gridKwh: 25, coveredThroughDate: "2026-12-19")
    }

    static func plan(status: String = "ok", charge1: EvPlannedChargeSession? = nil,
                     charge2: EvPlannedChargeSession? = nil) -> EvVehicleChargePlan {
        EvVehicleChargePlan(
            vehicleJobId: "car", vehicleName: "Car", capacityKwh: 60, targetStateOfCharge: 80, comfortFloorPct: 20,
            estimatedSoc: EvVehicleCurrentSoc(socPct: 50, source: "estimate", confidence: "high",
                                              recordedAt: "2026-12-17T18:00:00Z"),
            status: status, total10DayWallKwh: 40, coveredDays: 10, dailyTotals: [],
            charge1: charge1, charge2: charge2)
    }

    static func answer(_ plan: EvVehicleChargePlan, trips: Int = 3, now: Date = now) -> SmartShiftAnswer {
        let raw = SmartShiftAnswer.plan(plan, plannedTripCount: trips, currencyCode: "USD", timeZoneID: zone,
                                        now: now, locale: locale)
        return SmartShiftAnswer(headline: normalized(raw.headline) ?? "", savings: raw.savings,
                                detail: raw.detail, nextCharge: normalized(raw.nextCharge),
                                menuLine: normalized(raw.menuLine))
    }

    @Test func chargeToday() {
        let result = Self.answer(Self.plan(charge1: Self.session(startAt: Self.iso(days: 0, hour: 19))))
        #expect(result.headline == "Plug in at 7:00 PM")
        #expect(result.savings == "Save about $7.56")
        #expect(result.detail == "Covers your trips through Sat, Dec 19")
        #expect(result.nextCharge == nil)
        #expect(result.menuLine == "Today 7:00 PM")
    }

    @Test func chargeTomorrow() {
        let result = Self.answer(Self.plan(charge1: Self.session(startAt: Self.iso(days: 1, hour: 19))))
        #expect(result.headline == "Plug in tomorrow at 7:00 PM")
        #expect(result.menuLine == "Tomorrow 7:00 PM")
    }

    @Test func chargeSixDaysAwayNamesTheWeekday() {
        let result = Self.answer(Self.plan(charge1: Self.session(startAt: Self.iso(days: 6, hour: 19))))
        #expect(result.headline == "Plug in Wed at 7:00 PM")
        #expect(result.menuLine == "Wed 7:00 PM")
    }

    @Test func chargeSevenDaysAwayAddsTheDate() {
        let result = Self.answer(Self.plan(charge1: Self.session(startAt: Self.iso(days: 7, hour: 19))))
        #expect(result.headline == "Plug in Thu, Dec 24 at 7:00 PM")
        #expect(result.menuLine == "Thu, Dec 24 7:00 PM")
    }

    @Test func daysAreJudgedInTheSitesZoneNotThePhones() {
        // 03:00 UTC on Dec 24 is 7:00 PM on Dec 23 in Los Angeles: 6 days away there, 7 in UTC.
        let result = Self.answer(Self.plan(charge1: Self.session(startAt: "2026-12-24T03:00:00Z")))
        #expect(result.headline == "Plug in Wed at 7:00 PM")
        // 11:00 PM on Dec 17 in Los Angeles is already Dec 18 in UTC.
        let tonight = Self.answer(Self.plan(charge1: Self.session(startAt: "2026-12-18T07:00:00Z")))
        #expect(tonight.headline == "Plug in at 11:00 PM")
    }

    @Test func plugInNowFromStartUntilEnd() {
        let charge = Self.session(startAt: "2026-12-17T17:00:00Z", endAt: "2026-12-17T21:00:00Z")
        let during = Self.answer(Self.plan(charge1: charge))
        #expect(during.headline == "Plug in now")
        #expect(during.menuLine == "Now")
        #expect(during.savings == "Save about $7.56")
        let atStart = Self.answer(Self.plan(charge1: charge), now: Date(timeIntervalSince1970: 1_797_526_800))
        #expect(atStart.headline == "Plug in now")
        let atEnd = Self.answer(Self.plan(charge1: charge), now: Date(timeIntervalSince1970: 1_797_541_200))
        #expect(atEnd.headline != "Plug in now")
        let before = Self.answer(Self.plan(charge1: charge), now: Date(timeIntervalSince1970: 1_797_526_799))
        #expect(before.headline == "Plug in at 9:00 AM")
    }

    @Test func savingsShowAtAQuarterAndHideBelow() {
        let start = Self.iso(days: 1, hour: 19)
        #expect(Self.answer(Self.plan(charge1: Self.session(startAt: start, savings: 0.25))).savings
            == "Save about $0.25")
        #expect(Self.answer(Self.plan(charge1: Self.session(startAt: start, savings: 0.24))).savings == nil)
    }

    @Test func noPlannedTripsSaysUsualDriving() {
        let charge = Self.session(startAt: Self.iso(days: 1, hour: 19))
        #expect(Self.answer(Self.plan(charge1: charge), trips: 0).detail
            == "Covers your usual driving through Sat, Dec 19")
        #expect(Self.answer(Self.plan(status: "covered"), trips: 0).detail == "Enough for your usual driving")
        #expect(Self.answer(Self.plan(status: "covered"), trips: 4).detail == "Enough for your next 10 days of trips")
    }

    @Test func secondChargeIsOneQuietLine() {
        let result = Self.answer(Self.plan(
            charge1: Self.session(startAt: Self.iso(days: 1, hour: 19)),
            charge2: Self.session(startAt: Self.iso(days: 2, hour: 21))))
        #expect(result.nextCharge == "Next charge: Sat at 9:00 PM")
        let soon = Self.answer(Self.plan(
            charge1: Self.session(startAt: Self.iso(days: 0, hour: 19)),
            charge2: Self.session(startAt: Self.iso(days: 1, hour: 21))))
        #expect(soon.nextCharge == "Next charge: tomorrow at 9:00 PM")
        let far = Self.answer(Self.plan(
            charge1: Self.session(startAt: Self.iso(days: 1, hour: 19)),
            charge2: Self.session(startAt: Self.iso(days: 8, hour: 21))))
        #expect(far.nextCharge == "Next charge: Fri, Dec 25 at 9:00 PM")
    }

    @Test func statusesWithoutACharge() {
        let covered = Self.answer(Self.plan(status: "covered"))
        #expect(covered == SmartShiftAnswer(
            headline: "No charge needed", detail: "Enough for your next 10 days of trips",
            menuLine: "No charge needed"))
        let none = Self.answer(Self.plan(status: "no_driving"))
        #expect(none == SmartShiftAnswer(headline: "No trips planned",
                                         detail: "Nothing on your calendar for the next 10 days",
                                         menuLine: "No trips planned"))
        let soon = Self.answer(Self.plan(status: "insufficient_time"))
        #expect(soon == SmartShiftAnswer(headline: "Plug in now", detail: "Your next trip is soon", menuLine: "Now"))
        let full = Self.answer(Self.plan(status: "exceeds_capacity"))
        #expect(full == SmartShiftAnswer(
            headline: "Charge to 100%",
            detail: "Your trips need more than a full battery. Plan a stop to charge.", menuLine: "Charge to 100%"))
    }

    @Test func anUnknownStatusIsBlocked() {
        let result = Self.answer(Self.plan(status: "mystery"))
        #expect(result == SmartShiftAnswer(headline: "Can't compare times right now",
                                           detail: "Check back in a little while."))
        #expect(result.menuLine == nil)
    }

    @Test func theMenuLineDropsTheAtAndKeepsTheHeadline() {
        let sixDays = Self.answer(Self.plan(charge1: Self.session(startAt: Self.iso(days: 6, hour: 19))))
        #expect(sixDays.headline == "Plug in Wed at 7:00 PM")
        #expect(sixDays.menuLine == "Wed 7:00 PM")
        #expect(sixDays.menuLine?.contains(" at ") == false)
    }

    @Test func noDrivingWithTripsWeCouldntPlaceDoesNotSayTheCalendarIsEmpty() {
        let raw = SmartShiftAnswer.plan(
            Self.plan(status: "no_driving"), plannedTripCount: 0, unlocatedTripCount: 2, currencyCode: "USD",
            timeZoneID: Self.zone, now: Self.now, locale: Self.locale)
        #expect(raw.headline == "No trips planned")
        #expect(raw.detail == "We couldn't find locations for your trips")
        let empty = Self.answer(Self.plan(status: "no_driving"), trips: 0)
        #expect(empty.detail == "Nothing on your calendar for the next 10 days")
        let unknown = SmartShiftAnswer.plan(
            Self.plan(status: "no_driving"), plannedTripCount: 0, tripsAreKnown: false, currencyCode: "USD",
            timeZoneID: Self.zone, now: Self.now, locale: Self.locale)
        #expect(unknown.detail == nil)
    }

    // MARK: - A start in the past is never a future one

    private func phrase(_ iso: String) -> EvCalendarDateFormatting.StartPhrase {
        EvCalendarDateFormatting.startPhrase(iso, timeZoneID: Self.zone, now: Self.now, locale: Self.locale)
    }

    @Test func aStartEarlierTodayIsNotPresentedAsComing() {
        // 1:00 AM Dec 17 in Los Angeles, nine hours before `now`.
        let result = phrase("2026-12-17T09:00:00Z")
        #expect(Base.normalized(result.headline) == "earlier today at 1:00 AM")
        #expect(Base.normalized(result.inline) == "earlier today at 1:00 AM")
        #expect(Base.normalized(result.menu) == "Earlier today 1:00 AM")
    }

    @Test func aStartYesterdayOrBeforeNamesItsDay() {
        let yesterday = phrase("2026-12-17T03:00:00Z")
        #expect(Base.normalized(yesterday.headline) == "yesterday at 7:00 PM")
        let older = phrase("2026-12-14T03:00:00Z")
        #expect(Base.normalized(older.headline) == "Sun, Dec 13 at 7:00 PM")
        #expect(!Base.normalized(older.menu).contains(" at "))
    }

    @Test func aStartLaterTodayIsStillComing() {
        #expect(Base.normalized(phrase("2026-12-18T03:00:00Z").headline) == "at 7:00 PM")
    }

    // MARK: - On-device estimate

    static func estimate(
        _ comparison: Estimator.Comparison? = Base.comparison(),
        reason: Estimator.UnavailableReason? = nil,
        profile: LoadProfile = Base.car,
        forecast: ForecastAvailability = .ready,
        refreshUnavailable: Bool = false,
        timing: LoadTiming = Base.timing(),
        billingCycleEnd: Date = Base.at(24 * 20)
    ) -> SmartShiftAnswer? {
        let raw = SmartShiftAnswer.estimate(
            profile: profile, result: .init(comparison: comparison, unavailableReason: reason), forecast: forecast,
            refreshUnavailable: refreshUnavailable,
            inputs: .init(timing: timing, now: Base.now, billingCycleEnd: billingCycleEnd, currencyCode: "USD",
                          timeZone: "UTC"))
        return raw.map {
            SmartShiftAnswer(headline: normalized($0.headline) ?? "", savings: normalized($0.savings),
                             detail: normalized($0.detail), nextCharge: $0.nextCharge,
                             menuLine: normalized($0.menuLine))
        }
    }

    static func comparison(
        start: Date, costNow: Double = 5.27, cost: Double = 3.38, savings: Double = 1.89,
        safety: Estimator.Safety = .nowSafe
    ) -> Estimator.Comparison {
        Estimator.Comparison(
            costNow: costNow, recommendedStart: start, recommendedEnd: start.addingTimeInterval(5.9 * 3600),
            recommendedCost: cost, savings: savings, bestAlternativeSavings: savings, estimatedSolarContribution: 0,
            horizonStart: Base.now, horizonEnd: Base.horizonEnd, evaluatedStarts: [Base.now, start],
            assumptions: [], hasUnobservedBalance: false, lanes: Base.laterLanes,
            periodSwitches: [Base.at(16.5), Base.at(31), Base.at(40.5)], safety: safety)
    }

    @Test func laterStartThatSavesMoneyUsesTheJobsVerb() {
        let tomorrow = Self.estimate(Self.comparison(start: Base.at(40.5)))
        #expect(tomorrow == SmartShiftAnswer(headline: "Plug in tomorrow at 4:30 PM", savings: "Save about $1.89",
                                             menuLine: "Tomorrow 4:30 PM"))
        let pump = Self.estimate(Self.comparison(start: Base.at(40.5)), profile: Base.pump)
        #expect(pump?.headline == "Start tomorrow at 4:30 PM")
        let today = Self.estimate(Self.comparison(start: Base.at(16.5)), profile: Base.pump)
        #expect(today?.headline == "Start at 4:30 PM")
        #expect(today?.menuLine == "Today 4:30 PM")
    }

    @Test func nowIsBest() {
        let car = Self.estimate(Self.comparison(start: Base.now, savings: 0))
        #expect(car == SmartShiftAnswer(headline: "Plug in now", detail: "No cheaper time today", menuLine: "Now"))
        #expect(Self.estimate(Self.comparison(start: Base.now, savings: 0), profile: Base.pump)?.headline
            == "Start now")
    }

    @Test func nowIsNearlyAsGoodAsTomorrow() {
        let answer = Self.estimate(Self.comparison(start: Base.at(40.5), cost: 5.17, savings: 0.10),
                                   profile: Base.pump)
        #expect(answer == SmartShiftAnswer(headline: "Start now",
                                           detail: "Waiting until tomorrow only saves about $0.10", menuLine: "Now"))
    }

    @Test func safetyRulePicksADearerStart() {
        let answer = Self.estimate(Self.comparison(start: Base.at(40.5), cost: 5.67, savings: 0,
                                                   safety: .nowUnsafe(periodKey: "Peak")), profile: Base.pump)
        #expect(answer == SmartShiftAnswer(
            headline: "Start tomorrow at 4:30 PM",
            detail: "Costs about $0.40 more than now, but protects your Peak energy",
            menuLine: "Tomorrow 4:30 PM"))
    }

    @Test func noSafeStart() {
        let answer = Self.estimate(Self.comparison(start: Base.at(40.5), savings: 0,
                                                   safety: .noSafeStart(periodKey: "Peak")), profile: Base.pump)
        #expect(answer == SmartShiftAnswer(
            headline: "Start tomorrow at 4:30 PM",
            detail: "The least risky time. A cloudy week could still cost you more.",
            menuLine: "Tomorrow 4:30 PM"))
    }

    @Test func loadingForecastHasNoAnswerYet() {
        #expect(Self.estimate(forecast: .loading) == nil)
    }

    // MARK: - Blocked

    static func blocked(_ detail: String) -> SmartShiftAnswer {
        SmartShiftAnswer(headline: "Can't compare times right now", detail: detail)
    }

    @Test func blockedReasons() {
        #expect(Self.estimate(refreshUnavailable: true)
            == Self.blocked("Smart Shift couldn't refresh, so this could be out of date."))
        #expect(Self.estimate(nil, reason: .staleBalance) == Self.blocked("Your energy data is more than an hour old."))
        #expect(Self.estimate(nil, reason: .missingTariff)
            == Self.blocked("Add a rate plan so Smart Shift can compare costs."))
        #expect(Self.estimate(timing: Base.timing(hasTariff: false))
            == Self.blocked("Add a rate plan so Smart Shift can compare costs."))
        #expect(Self.estimate(nil, reason: .incompleteBalance)
            == Self.blocked("Some of this bill's energy data is missing."))
        #expect(Self.estimate(nil, reason: .noFittingRun, profile: Base.pump, billingCycleEnd: Base.at(10))
            == Self.blocked("This job would run past the end of this bill."))
        #expect(Self.estimate(nil, reason: .noFittingRun, profile: Base.pump)
            == Self.blocked("This job is longer than Smart Shift can plan for right now."))
        for reason in [Estimator.UnavailableReason.invalidInput, .incompleteCoverage, .incompleteContext] {
            #expect(Self.estimate(nil, reason: reason) == Self.blocked("Check back in a little while."))
        }
        #expect(Self.estimate(nil) == Self.blocked("Check back in a little while."))
    }

    @Test func alreadyChargedAtTheTarget() {
        #expect(Self.estimate(nil, reason: .noEnergyNeeded) == SmartShiftAnswer(
            headline: "Already charged", detail: "Your car is at its target.", menuLine: "No charge needed"))
    }

    @Test func blockedHasNoMenuLine() {
        #expect(Self.estimate(nil, reason: .staleBalance)?.menuLine == nil)
    }

    @Test func noJargonInAnyString() {
        let unsafe = Estimator.Safety.nowUnsafe(periodKey: "Peak")
        let plan = Self.plan(charge1: Self.session(startAt: Self.iso(days: 1, hour: 19)),
                             charge2: Self.session(startAt: Self.iso(days: 2, hour: 21)))
        let answers: [SmartShiftAnswer?] = [
            Self.estimate(Self.comparison(start: Base.at(40.5), cost: 5.67, savings: 0, safety: unsafe)),
            Self.estimate(Self.comparison(start: Base.at(40.5), savings: 0, safety: .noSafeStart(periodKey: "Peak"))),
            Self.estimate(nil, reason: .incompleteBalance), Self.estimate(nil, reason: .staleBalance),
            Self.answer(plan)
        ]
        let texts = answers.compactMap(\.self).flatMap { [$0.headline, $0.savings, $0.detail, $0.nextCharge] }
        for text in texts.compactMap(\.self) {
            for banned in ["kWh", "cushion", "bank", "billing cycle", "observations", "horizon"] {
                #expect(!text.contains(banned), "\(text)")
            }
        }
    }

    // MARK: - Trip reasons

    @Test func tripReasonsUseTheServersRealValues() {
        #expect(EvTripForecast.reasonLabel("location_not_found") == "Location not found")
        #expect(EvTripForecast.reasonLabel("over_driving_limit") == "Over round-trip cap")
        #expect(EvTripForecast.reasonLabel("exceeds_max_miles") == "Over round-trip cap")
    }
}
