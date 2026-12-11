import Foundation
import PWUsageCore
import SwiftUI

extension LoadTimingView {
    /// Everything one body pass worked out for the open job and the menu's other jobs.
    struct SmartShiftPass {
        let job: LoadProfile
        let priced: SmartShiftPricedJob
        /// Every job's answer, for the title menu.
        let answers: [String: SmartShiftAnswer]
        /// The estimate's screen; nil while a server plan answers, since the estimate wasn't run.
        let screen: SmartShiftScreen?
        /// This job's on-device estimate and screen, run now if the page didn't need them. The details sheet
        /// asks, for its notes and diagnostics.
        let onDevice: () -> (evaluation: SmartShiftEvaluation, screen: SmartShiftScreen)
        let timing: LoadTiming
        let now: Date
        let billingCycleEnd: Date
        /// What the pass was offered, kept so "Copy diagnostics" can record it.
        let balanceSourceTime: Date?
        let intervals: [SolarForecastInterval]?
        let context: LoadTimingForecastEstimator.PlanningContext?

        var verdict: SmartShiftVerdict? { screen.flatMap(Self.verdict) }

        static func verdict(_ screen: SmartShiftScreen) -> SmartShiftVerdict? {
            if case let .verdict(verdict) = screen.content { verdict } else { nil }
        }
    }

    /// One page for every job. Until the first answer is known it shows the page's own shape, never an
    /// estimate that is then swapped for a plan. Jobs that haven't loaded skip the evaluation.
    @ViewBuilder
    var screenContent: some View {
        let pass = response.flatMap { smartShiftPass(now: Date(), response: $0) }
        switch SmartShiftScreenRoute.resolve(
            jobsUnavailable: SmartShiftJobsNotice.from(profileStore.loadState) == .unavailable,
            jobsLoading: profileStore.loadState == .loading, hasJob: selectedProfile != nil,
            hasPass: pass != nil, billUnavailable: coordinator.bill.isUnavailable) {
        case .jobsUnavailable: scrolling { jobsUnavailableView }
        case .loading: loadingPage
        case .noJobs: scrolling { noJobsCard }
        case .page: pass.map { passContent($0) }
        case .noResponse: noResponsePage
        }
    }

    /// Loading, the answer or the blocked explanation. Every job's answer reaches the title menu whichever
    /// shows, so the menu keeps its lines while the open job loads.
    private func passContent(_ pass: SmartShiftPass) -> some View {
        let content = SmartShiftPageContent.resolve(
            pass.priced, refreshSettled: coordinator.refreshSettled, billUnavailable: coordinator.bill.isUnavailable)
        return Group {
            switch content {
            case .loading: loadingPage
            case let .answer(answer), let .blocked(answer): page(pass, answer: answer)
            }
        }
        .onChange(of: pass.answers, initial: true) { _, answers in menuAnswers = answers }
    }

    private var loadingPage: some View {
        SmartShiftPageLoading(showsBattery: selectedProfile?.kind == .car)
    }

    private func scrolling(@ViewBuilder _ content: () -> some View) -> some View {
        ScrollView {
            content()
                .padding(20)
                .frame(maxWidth: SectionTheme.maxContentWidth)
                .frame(maxWidth: .infinity)
        }
    }

    var jobsUnavailableView: some View {
        EmptyStateScreen(
            symbol: "wifi.exclamationmark", title: SmartShiftJobsNotice.unavailableTitle,
            message: SmartShiftJobsNotice.unavailableDetail, actionTitle: "Retry",
            isBusy: isRetrying,
            action: {
                guard !isRetrying else { return }
                isRetrying = true
                Task {
                    await profileStore.refresh()
                    isRetrying = false
                }
            })
    }

    private var noJobsCard: some View {
        LoadTimingCard {
            Text("Add a Job").font(.headline)
            Text("Add a job to see when it's cheapest to run.").foregroundStyle(.secondary)
            Button("Add a Job", systemImage: "plus") { isProfileSheetPresented = true }
                .frame(minHeight: 44)
        }
    }

    private var noResponsePage: some View {
        let message = LoadTimingPresentation.noResponseRecommendationMessage
        return SmartShiftPage {
            SmartShiftAnswerCard(answer: SmartShiftAnswer(headline: message.title, detail: message.detail))
        } supporting: {
        } footer: {
        }
    }

    /// Re-run on scroll and when the headline moves without one (notice, job or layout change).
    func heroFrameChanged(_ frame: CGRect) {
        heroTracking.frame = frame
        updateHeroVisibility()
    }

    func scrollOffsetChanged(_ visibleTop: Double) {
        heroTracking.visibleTop = visibleTop
        updateHeroVisibility()
    }

    private func updateHeroVisibility() {
        let isVisible = heroTracking.isHeroVisible
        if isVisible != heroIsVisible { heroIsVisible = isVisible }
    }

    /// Prices every saved job with the solar forecast when it's usable and with balances held still
    /// otherwise, so the title menu has a line for each, then picks the open job's answer.
    func smartShiftPass(now: Date, response: MobileBillResponse) -> SmartShiftPass? {
        guard let job = selectedProfile else { return nil }
        let timing = timing ?? LoadTiming(
            hasTariff: false, hasCycleData: false, activeIsCheapest: false, periods: [], pricingPeriods: [],
            tariffTimeline: [], nextCheaper: nil, nextCheaperPhrase: nil, nextStartPhraseByKey: [:])
        let availability = LoadTimingForecastPresentation.forecastAvailability(
            .init(state: coordinator.solarForecastState,
                  connection: coordinator.forecastConnectionForConsumers,
                  cause: coordinator.solarForecastUnavailableCause,
                  reason: coordinator.solarForecastUnavailableReason,
                  forecastFetchedAt: coordinator.publishedForecastFetchedAt,
                  now: now),
            usesAutomaticForecast: coordinator.usesAutomaticSolarForecast,
            automaticStatus: coordinator.solarLayoutStatus
        )
        // One evaluator per pass, so every Job shares the projection's plan.
        let intervals = coordinator.publishedForecastIntervals
        // Without a usable forecast, the household pattern's grid history still projects the banks.
        let context = coordinator.loadPlanningContext ?? coordinator.householdPattern
        let evaluate = SmartShiftPresentation.evaluator(.init(
            now: now, timing: timing, forecast: availability, intervals: intervals, context: context,
            balanceSourceTime: response.sources.energyDataThrough, billingCycleEnd: response.currentBill.cycleEnd,
            currencyCode: currencyCode, timeZone: timeZone
        ))
        let screenInputs = SmartShiftPresentation.ScreenInputs(
            timing: timing, now: now, billingCycleEnd: response.currentBill.cycleEnd,
            currencyCode: currencyCode, timeZone: timeZone)
        let pricing = SmartShiftJobPricing(
            evaluate: evaluate, screen: screenInputs, refreshUnavailable: coordinator.bill.isUnavailable,
            forecastState: coordinator.evForecastState, now: now, evTrips: coordinator.evTrips,
            tripsAreKnown: coordinator.evTripsAreKnown, refreshFailed: coordinator.evForecastRefreshFailed)
        let priced = pricing.priceAll(profileStore.profiles)
        guard let selected = priced[job.id] else { return nil }
        let refreshUnavailable = coordinator.bill.isUnavailable
        func makeScreen(_ evaluation: SmartShiftEvaluation) -> SmartShiftScreen {
            SmartShiftPresentation.make(
                profile: job, result: evaluation.result, forecast: evaluation.forecast,
                refreshUnavailable: refreshUnavailable, inputs: screenInputs)
        }
        let screen = selected.evaluation.map(makeScreen)
        return SmartShiftPass(
            job: job, priced: selected, answers: priced.compactMapValues(\.answer), screen: screen,
            onDevice: {
                let evaluation = selected.evaluation ?? evaluate(job)
                return (evaluation, screen ?? makeScreen(evaluation))
            },
            timing: timing, now: now, billingCycleEnd: response.currentBill.cycleEnd,
            balanceSourceTime: response.sources.energyDataThrough, intervals: intervals, context: context)
    }
}
