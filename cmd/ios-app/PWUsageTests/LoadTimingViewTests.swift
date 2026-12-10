import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Load Timing Presentation Tests")
struct LoadTimingViewTests {
    private static let now = Date(timeIntervalSince1970: 1_800_000_000)
    private static let locale = Locale(identifier: "en_US")

    private func forecastAvailability(
        state: SolarForecastEnhancementState,
        connection: SolarForecastConnectionState,
        cause: SolarForecastUnavailableCause?,
        reason: SolarForecastUnavailableReason?,
        forecastFetchedAt: Date?
    ) -> ForecastAvailability {
        LoadTimingForecastPresentation.forecastAvailability(
            .init(state: state, connection: connection, cause: cause, reason: reason,
                  forecastFetchedAt: forecastFetchedAt, now: Self.now),
            usesAutomaticForecast: false, automaticStatus: nil)
    }

    @Test("Dashboard summary keeps its active rate and measured balance")
    func dashboardSummaryRetainsObservedDetails() {
        let summary = DashboardPresentation.loadTimingSummary(
            .init(periodName: "Off peak", buyRate: 0.48, sellRate: 0.12, marginalCost: 0.12,
                  basis: "sell", balanceKwh: 10, energyDataThrough: nil),
            hasTariff: true,
            currencyCode: "USD",
            locale: Self.locale
        )
        #expect(summary.title == "Off peak")
        #expect(summary.rate == "12¢/kWh")
        #expect(summary.balance == "Banked 10.0 kWh")
        #expect(summary.isBanked)
    }

    @Test("Unobserved active period shows its configured buy rate and no balance")
    func dashboardSummaryRetainsUnobservedState() {
        let summary = DashboardPresentation.loadTimingSummary(
            .init(periodName: "Peak", buyRate: 0.48, sellRate: 0.12, marginalCost: nil,
                  basis: "unobserved", balanceKwh: nil, energyDataThrough: nil),
            hasTariff: true,
            currencyCode: "USD",
            locale: Self.locale
        )
        #expect(summary.rate == "48¢/kWh")
        #expect(summary.balance == "No bank yet")
        #expect(!summary.isBanked)
    }

    @Test("Live tariff summary preserves missing tariff and unobserved balance states")
    func dashboardSummaryRetainsUnavailableAndUnobservedStates() {
        #expect(DashboardPresentation.loadTimingSummary(nil, hasTariff: false).message == "No rate plan is set up")
        #expect(DashboardPresentation.loadTimingSummary(nil, hasTariff: true).message == "No live summary is available")
        let owed = DashboardPresentation.loadTimingSummary(
            .init(periodName: "Peak", buyRate: 0.48, sellRate: 0.12, marginalCost: 0.48,
                  basis: "buy", balanceKwh: -4, energyDataThrough: nil),
            hasTariff: true,
            currencyCode: "USD",
            locale: Self.locale
        )
        #expect(owed.balance == "Owed 4.0 kWh")
        #expect(!owed.isBanked)
        let unobservedWithBalance = DashboardPresentation.loadTimingSummary(
            .init(periodName: "Peak", buyRate: 0.48, sellRate: 0.12, marginalCost: nil,
                  basis: "unobserved", balanceKwh: 5, energyDataThrough: nil),
            hasTariff: true
        )
        #expect(unobservedWithBalance.balance == "No bank yet")
        #expect(!unobservedWithBalance.isBanked)
    }

    @Test("Live rate stays hidden until bill currency is known")
    func liveSummaryWaitsForCurrency() {
        let timing = ActiveLoadTiming(periodName: "Peak", buyRate: 0.485, sellRate: 0.12,
                                      marginalCost: 0.485, basis: "buy", balanceKwh: 2,
                                      energyDataThrough: nil)
        let unlocalized = DashboardPresentation.loadTimingSummary(timing, hasTariff: true)
        #expect(unlocalized.rate == nil)
        #expect(!unlocalized.accessibilityLabel.contains("cents per kilowatt-hour"))
        let localized = DashboardPresentation.loadTimingSummary(
            timing, hasTariff: true, currencyCode: "USD", locale: Self.locale
        )
        #expect(localized.rate == "49¢/kWh")
        #expect(localized.accessibilityLabel.contains("49 cents per kilowatt-hour"))
    }

    @Test("Profile chip title honors edited profile values")
    func profileChipUsesEditedProfile() {
        let edited = LoadProfile(id: "washer", name: "Washer", kind: .appliance,
                                 energyKwh: 3.5, durationHours: 2.25, carSettings: nil)
        #expect(LoadTimingPresentation.profileChipTitle(edited) == "Washer · 3.5 kWh")

        let editedCar = LoadProfile(
            id: "car", name: "Car", kind: .car, energyKwh: 999, durationHours: 999,
            carSettings: CarLoadSettings(capacityKwh: 80, initialStateOfCharge: 10,
                                         targetStateOfCharge: 50, chargingLevel: .level1)
        )
        #expect(LoadTimingPresentation.profileChipTitle(editedCar) == "Car · 32 kWh battery")
        #expect(LoadTimingPresentation.profileChipAccessibilityLabel(editedCar)
            .contains("37.6 kilowatt-hours from the wall"))
    }

    @Test("Source time has an explicit label")
    func sourceTimeIsLabelled() {
        let sourceTime = Date(timeIntervalSince1970: 1_800_000_000)
        let summary = LoadTimingPresentation.sourceTimeSummary(sourceTime, timeZone: "UTC")
        #expect(summary.hasPrefix("Energy usage through "))
        #expect(summary.contains("8:00"))
    }

    @Test("A failed refresh without saved response shows recommendation failure without inventing estimates")
    func missingResponseRecommendationExplainsRefreshFailure() {
        let message = LoadTimingPresentation.noResponseRecommendationMessage
        #expect(message.title == "Recommendation unavailable")
        #expect(message.detail.contains("refresh failed"))
        #expect(message.detail.contains("bill data"))
    }

    // MARK: - Smart Shift card wiring

    @Test("Forecast states map to what the Smart Shift card can show")
    func forecastAvailabilityMapsStates() throws {
        typealias Presentation = LoadTimingForecastPresentation
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let fresh = now.addingTimeInterval(-25 * 60)
        #expect(forecastAvailability(state: .basic, connection: .notConnected, cause: nil, reason: nil,
                                     forecastFetchedAt: nil) == ForecastAvailability.none)
        #expect(forecastAvailability(state: .loadingWithBasic, connection: .ready, cause: nil, reason: nil,
                                     forecastFetchedAt: nil) == .loading)
        // A refresh keeps the previous batch in memory; while it is still fresh it keeps
        // pricing the card, so the verdict doesn't flip to the forecast-free answer and back.
        #expect(forecastAvailability(state: .loadingWithBasic, connection: .ready, cause: nil, reason: nil,
                                     forecastFetchedAt: fresh) == .ready)
        #expect(forecastAvailability(state: .loadingWithBasic, connection: .ready, cause: nil, reason: nil,
                                     forecastFetchedAt: now.addingTimeInterval(-7 * 3600)) == .loading)
        #expect(forecastAvailability(state: .basic, connection: .awaitingArraySelection,
                                     cause: nil, reason: nil,
                                     forecastFetchedAt: nil)
                == .unusable("Choose your solar arrays to add a forecast."))
        #expect(forecastAvailability(state: .enhanced, connection: .ready, cause: nil, reason: nil,
                                     forecastFetchedAt: fresh) == .ready)
        #expect(forecastAvailability(
            state: .failedWithBasic, connection: .ready, cause: .rateLimited, reason: nil,
            forecastFetchedAt: fresh
        ) == .unusable("The forecast provider is limiting requests."))
        #expect(forecastAvailability(state: .failedWithBasic, connection: .ready,
                                     cause: nil, reason: .insufficientHistory,
                                     forecastFetchedAt: fresh)
                == .unusable("Your household profile needs at least 5 complete days in the last 14 days."))
        #expect(forecastAvailability(state: .enhanced, connection: .ready, cause: nil, reason: nil,
                                     forecastFetchedAt: now.addingTimeInterval(-7 * 3600))
                == .unusable("The forecast was too old or incomplete to use."))
        #expect(Presentation.forecastUnavailableNote(.staleBalance)
            == "Energy observations are too old for the solar comparison, so it's paused.")
    }

    @Test("Forecast notes keep their reason and avoid misleading clock advice")
    func forecastNotesKeepReasonsAccurate() {
        typealias Presentation = LoadTimingForecastPresentation
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        #expect(Presentation.forecastUnavailableNote(.noFittingRun) == "This load is longer than the search horizon.")
        #expect(Presentation.forecastUnavailableNote(.incompleteContext)
            == "There is not enough household history yet to estimate expected usage.")
        #expect(Presentation.forecastUnavailableNote(.missingTariff)
            == "An active rate plan is needed before costs can be compared.")

        let malformed = forecastAvailability(
            state: .failedWithBasic, connection: .ready, cause: nil, reason: .contextMalformed,
            forecastFetchedAt: nil
        )
        #expect(malformed == .unusable(
            "The household profile your server sent could not be read by this app version, "
                + "so start times cannot be compared right now."))
        if case .unusable(let note) = malformed {
            #expect(!note.localizedCaseInsensitiveContains("date and time"))
        }

        #expect(forecastAvailability(
            state: .failedWithBasic, connection: .ready, cause: .budgetExhausted, reason: nil,
            forecastFetchedAt: nil
        ) == .unusable("This device has used its forecast allowance for today."))
        #expect(forecastAvailability(
            state: .failedWithBasic, connection: .ready, cause: nil, reason: .timestampMisaligned,
            forecastFetchedAt: nil
        ) == .unusable(
            "Your energy readings exist, but their timestamps do not line up with this site's local time, "
                + "so a household profile cannot be built."))

        let future = forecastAvailability(
            state: .enhanced, connection: .ready, cause: nil, reason: nil,
            forecastFetchedAt: now.addingTimeInterval(10 * 60)
        )
        #expect(future == .unusable(Presentation.firstSentence(Presentation.futureDatedForecastNote)))
        if case .unusable(let note) = future {
            #expect(!note.contains("too old"))
        }
    }

    @Test("Smart Shift opens on the last Job viewed")
    @MainActor
    func defaultJobIsLastViewed() throws {
        let suiteName = "LoadTimingViewTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        func store() -> LoadProfileStore {
            LoadProfileStore(siteID: "s1", transport: DemoAPI(), cache: SiteJobsCache(userDefaults: defaults))
        }
        let cache = SiteJobsCache(userDefaults: defaults)
        var jobs = DemoAPI.starterJobs()
        cache.save(jobs, siteID: "s1", at: Date())
        #expect(LoadTimingView.shownJobID(store: store()) == "car")
        jobs = jobs.map { job in
            var job = job
            job.isSelected = job.id == "dryer"
            return job
        }
        cache.save(jobs, siteID: "s1", at: Date())
        #expect(LoadTimingView.shownJobID(store: store()) == "dryer")
    }

    @Test("The job on screen follows the store's selection, so a refused pick goes back")
    @MainActor
    func shownJobFollowsRolledBackSelection() async throws {
        let suiteName = "LoadTimingViewTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        let store = LoadProfileStore(siteID: "s1", transport: RefusingJobsTransport(jobs: DemoAPI.starterJobs()),
                                     cache: SiteJobsCache(userDefaults: defaults))
        await store.refresh()
        #expect(LoadTimingView.shownJobID(store: store) == "car")
        try store.selectProfile(id: "washer")
        #expect(LoadTimingView.shownJobID(store: store) == "washer", "A pick shows at once.")
        for _ in 0 ..< 100 where store.lastError == nil {
            try await Task.sleep(for: .milliseconds(10))
        }
        #expect(store.lastError != nil)
        #expect(LoadTimingView.shownJobID(store: store) == "car", "A refused pick goes back to the saved one.")
    }

    @Test("A forecast comparison that can't run falls back to the forecast-free one and says why")
    func forecastFailureFallsBackToFlat() throws {
        let now = SmartShiftPresentationTests.now
        let timing = SmartShiftPresentationTests.timing()
        let intervals = [SolarForecastInterval(periodStart: SmartShiftPresentationTests.at(0),
                                               periodEnd: SmartShiftPresentationTests.at(48), powerKw: 0)]
        let slots = stride(from: 0, to: 1440, by: 30).map {
            LoadTimingForecastEstimator.PlanningSlot(localMinute: $0, homeKw: 0, batteryNetChargeKw: 0)
        }
        let context = LoadTimingForecastEstimator.PlanningContext(timeZone: "UTC", slots: slots, asOf: now)
        func evaluate(_ forecast: ForecastAvailability, sourceAge: TimeInterval?) -> SmartShiftEvaluation {
            SmartShiftPresentation.evaluate(
                profile: SmartShiftPresentationTests.car,
                inputs: .init(now: now, timing: timing, forecast: forecast,
                              intervals: forecast == .ready ? intervals : nil,
                              context: forecast == .ready ? context : nil,
                              balanceSourceTime: sourceAge.map { now.addingTimeInterval(-$0) },
                              billingCycleEnd: now.addingTimeInterval(20 * 86_400),
                              currencyCode: "USD", timeZone: "UTC"))
        }

        let fresh = evaluate(.ready, sourceAge: 0)
        #expect(fresh.forecast == .ready)
        #expect(fresh.result.comparison?.assumptions.contains { $0.contains("historical local-time profile") } == true)

        let stale = evaluate(.ready, sourceAge: 40 * 60)
        #expect(stale.result.comparison != nil)
        #expect(stale.forecast == .unusable(LoadTimingForecastPresentation.forecastUnavailableNote(.staleBalance)))

        let none = evaluate(.none, sourceAge: 0)
        #expect(none.forecast == ForecastAvailability.none)
        #expect(none.result.comparison?.assumptions.contains {
            $0 == "Banks are held at today's observed values; no solar or household use is projected."
        } == true)
        #expect(none.result.comparison?.assumptions.contains {
            $0 == "Estimated cost uses each period's current bank through the shared horizon."
        } == true)
        #expect(none.result.comparison?.assumptions.contains {
            $0.localizedCaseInsensitiveContains("balance")
        } == false)

        let missingSource = evaluate(.none, sourceAge: nil)
        #expect(missingSource.result.unavailableReason == .staleBalance)
    }

    @Test("One pass's evaluator prices every Job exactly as evaluating each alone")
    func passEvaluatorMatchesPerJobEvaluation() {
        let now = SmartShiftPresentationTests.now
        let timing = SmartShiftPresentationTests.timing()
        let intervals = [SolarForecastInterval(periodStart: SmartShiftPresentationTests.at(0),
                                               periodEnd: SmartShiftPresentationTests.at(48), powerKw: 2)]
        let slots = stride(from: 0, to: 1440, by: 30).map {
            LoadTimingForecastEstimator.PlanningSlot(localMinute: $0, homeKw: 0.5, batteryNetChargeKw: 0)
        }
        let context = LoadTimingForecastEstimator.PlanningContext(timeZone: "UTC", slots: slots, asOf: now)
        let jobs = [SmartShiftPresentationTests.car, SmartShiftPresentationTests.pump,
                    LoadProfile(id: "kettle", name: "Boil the kettle", kind: .appliance,
                                energyKwh: 0.2, durationHours: 0.1, carSettings: nil)]
        for (forecast, sourceAge) in [(ForecastAvailability.ready, 0.0), (.ready, 40.0 * 60), (.none, 0)] {
            let evaluate = SmartShiftPresentation.evaluator(.init(
                now: now, timing: timing, forecast: forecast, intervals: intervals, context: context,
                balanceSourceTime: now.addingTimeInterval(-sourceAge),
                billingCycleEnd: now.addingTimeInterval(20 * 86_400),
                currencyCode: "USD", timeZone: "UTC"))
            for job in jobs {
                let alone = SmartShiftPresentation.evaluate(
                    profile: job,
                    inputs: .init(now: now, timing: timing, forecast: forecast, intervals: intervals,
                                  context: context,
                                  balanceSourceTime: now.addingTimeInterval(-sourceAge),
                                  billingCycleEnd: now.addingTimeInterval(20 * 86_400),
                                  currencyCode: "USD", timeZone: "UTC"))
                #expect(evaluate(job) == alone)
            }
        }
    }

    @Test("A source inside the current minute is not in the future on a minute-aligned timeline")
    func freshnessLabelUsesRealClockWithinTimelineMinute() {
        let minuteStart = Date(timeIntervalSince1970: 1_800_000_000)
        let clock = minuteStart.addingTimeInterval(35)
        func status(_ source: Date, clock: Date) -> String {
            LoadTimingPresentation.sourceStatus(
                isUnavailable: false, energyDataThrough: source, timelineDate: minuteStart, clock: clock
            )
        }
        #expect(status(minuteStart.addingTimeInterval(30), clock: clock) == "Updated just now")
        #expect(status(clock.addingTimeInterval(90), clock: clock) == "Source time is in the future")
        // A resumed timeline can hand over a date later than the clock; the later one wins.
        let lateEntry = status(minuteStart.addingTimeInterval(-120), clock: minuteStart.addingTimeInterval(-300))
        #expect(lateEntry == "Updated 2 min ago")
    }

    @Test("Driving efficiency formats and parses decimals using the user's locale")
    func drivingEfficiencyParsesLocaleDecimals() {
        let usLocale = Locale(identifier: "en_US")
        let frenchLocale = Locale(identifier: "fr_FR")
        let germanLocale = Locale(identifier: "de_DE")

        #expect(CarDrivingForecastSection.formatDecimal(3.5, fractionDigits: 2, locale: usLocale) == "3.5")
        #expect(CarDrivingForecastSection.formatDecimal(3.5, fractionDigits: 2, locale: frenchLocale) == "3,5")
        #expect(CarDrivingForecastSection.formatDecimal(3.5, fractionDigits: 2, locale: germanLocale) == "3,5")
        #expect(CarDrivingForecastSection.parseDecimal("3.5", locale: usLocale) == 3.5)
        #expect(CarDrivingForecastSection.parseDecimal("3,5", locale: frenchLocale) == 3.5)
        #expect(CarDrivingForecastSection.parseDecimal("3,5", locale: germanLocale) == 3.5)
        #expect(CarDrivingForecastSection.parseDecimal("3.5", locale: frenchLocale) == 3.5)
        #expect(CarDrivingForecastSection.parseDecimal("3,5abc", locale: frenchLocale) == nil)
        #expect(CarDrivingForecastSection.parseDecimal("not-a-number", locale: frenchLocale) == nil)
        #expect(CarDrivingForecastSection.parseDecimal("   ", locale: usLocale) == nil)
    }
}

/// Lists the starters and refuses every write, as the server does offline.
private struct RefusingJobsTransport: SmartShiftJobsTransport {
    let jobs: [SiteJob]
    func fetchJobs(siteID _: String) async throws -> [SiteJob] { jobs }
    func send(_: SiteJobRequest, siteID _: String) async throws -> SiteJobsResult {
        throw URLError(.notConnectedToInternet)
    }
}
