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
        let screen: SmartShiftScreen
        let timing: LoadTiming
        let now: Date
        let billingCycleEnd: Date
        /// What the pass was offered, kept so "Copy diagnostics" can record it.
        let balanceSourceTime: Date?
        let intervals: [SolarForecastInterval]?
        let context: LoadTimingForecastEstimator.PlanningContext?

        var verdict: SmartShiftVerdict? {
            if case let .verdict(verdict) = screen.content { verdict } else { nil }
        }
    }

    /// While a foreground/sign-in refresh is still importing today's history, hold
    /// back the stale-observations warning so it doesn't flash over readings about to be replaced.
    static func waitsForFreshObservations(
        unavailableReason: LoadTimingForecastEstimator.UnavailableReason?,
        refreshSettled: Bool,
        billUnavailable: Bool
    ) -> Bool {
        unavailableReason == .staleBalance && !refreshSettled && !billUnavailable
    }

    /// One page for every job. Until the first answer is known it shows the page's own shape, never an
    /// estimate that is then swapped for a plan. Jobs that haven't loaded skip the evaluation.
    @ViewBuilder
    var screenContent: some View {
        if SmartShiftJobsNotice.from(profileStore.loadState) == .unavailable {
            scrolling { jobsUnavailableView }
        } else if profileStore.loadState == .loading {
            loadingPage
        } else if selectedProfile == nil {
            scrolling { noJobsCard }
        } else if let response, let pass = smartShiftPass(now: Date(), response: response) {
            if let answer = pass.priced.answer, !Self.waitsForFreshObservations(
                unavailableReason: pass.priced.evaluation.result.unavailableReason,
                refreshSettled: coordinator.refreshSettled,
                billUnavailable: coordinator.bill.isUnavailable
            ) {
                page(pass, answer: answer)
            } else {
                loadingPage
            }
        } else if coordinator.bill.isUnavailable {
            noResponsePage
        } else {
            loadingPage
        }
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
            forecastState: coordinator.evForecastState, now: now)
        let priced = pricing.priceAll(profileStore.profiles)
        guard let selected = priced[job.id] else { return nil }
        let screen = SmartShiftPresentation.make(
            profile: job, result: selected.evaluation.result, forecast: selected.evaluation.forecast,
            refreshUnavailable: coordinator.bill.isUnavailable, inputs: screenInputs)
        return SmartShiftPass(
            job: job, priced: selected, answers: priced.compactMapValues(\.answer), screen: screen, timing: timing,
            now: now, billingCycleEnd: response.currentBill.cycleEnd,
            balanceSourceTime: response.sources.energyDataThrough, intervals: intervals, context: context)
    }
}
