import Foundation
import PWUsageCore
import SwiftUI

extension LoadTimingView {
    struct SmartShiftState {
        let screen: SmartShiftScreen
        let profile: LoadProfile?
        let evaluation: SmartShiftEvaluation?
        let timing: LoadTiming
        let now: Date
        let billingCycleEnd: Date
        let hint: BetterJobHint?
        /// What the pass was offered, kept so "Copy diagnostics" can record it.
        let balanceSourceTime: Date?
        let intervals: [SolarForecastInterval]?
        let context: LoadTimingForecastEstimator.PlanningContext?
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

    /// When the selected car has a linked calendar with an active charging plan or status,
    /// the EV calendar card replaces the generic Smart Shift card so the user sees one
    /// unified recommendation instead of two competing suggested times.
    var activeCalendarVehiclePlan: EvVehicleChargePlan? {
        guard let selectedProfile, selectedProfile.kind == .car,
              let forecast = coordinator.evCalendarForecast, forecast.hasCalendars,
              let plan = forecast.vehicles.first(where: { $0.vehicleJobId == selectedProfile.id })
        else { return nil }
        let drivesHeadline = plan.charge1 != nil
            || ["covered", "no_driving", "insufficient_time", "exceeds_capacity"].contains(plan.status)
        return drivesHeadline ? plan : nil
    }

    /// Jobs that haven't loaded skip the evaluation: there is nothing to evaluate until the list arrives.
    @ViewBuilder
    var screenContent: some View {
        if SmartShiftJobsNotice.from(profileStore.loadState) == .unavailable {
            jobsUnavailableView
        } else if profileStore.loadState == .loading {
            loadingCard
        } else {
            if coordinator.bill.isUnavailable {
                AvailabilityBanner(message: "Smart Shift could not be refreshed. Showing saved data.",
                                   symbol: "clock.badge.exclamationmark")
            }
            if let response {
                let timingForDisplay = timing ?? LoadTiming(
                    hasTariff: false,
                    hasCycleData: false,
                    activeIsCheapest: false,
                    periods: [],
                    pricingPeriods: [],
                    tariffTimeline: [],
                    nextCheaper: nil,
                    nextCheaperPhrase: nil,
                    nextStartPhraseByKey: [:]
                )
                let state = smartShiftState(now: Date(), timing: timingForDisplay, response: response)
                if Self.waitsForFreshObservations(
                    unavailableReason: state.evaluation?.result.unavailableReason,
                    refreshSettled: coordinator.refreshSettled,
                    billUnavailable: coordinator.bill.isUnavailable
                ) {
                    loadingCard
                } else {
                    if activeCalendarVehiclePlan == nil {
                        jobCard(state)
                            // Reading the counter re-runs this pass after a scheduled refresh so the task re-arms.
                            .onChange(of: staleRefreshes) { _, _ in }
                            .task(id: SmartShiftPresentation.nextRefresh(
                                comparison: state.evaluation?.result.comparison, now: state.now)) {
                                    guard let refresh = SmartShiftPresentation.nextRefresh(
                                        comparison: state.evaluation?.result.comparison, now: state.now) else { return }
                                    // A second past the boundary, so the next pass sees it as passed.
                                    let delay = max(0, refresh.timeIntervalSinceNow) + 1
                                    do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                                    staleRefreshes &+= 1
                            }
                    }
                    EvCalendarForecastSection(
                        coordinator: coordinator,
                        siteID: site.id,
                        selectedProfile: selectedProfile,
                        isPrimaryHeroCard: activeCalendarVehiclePlan != nil,
                        onOpenCarSettings: { openCarSettingsEditor() },
                        onOpenCalendarSettings: { isCalendarSettingsPresented = true },
                        onOpenTrips: { isTripsSheetPresented = true },
                        onChargeConfirmed: { await profileStore.refresh() },
                        header: { carSummaryRow },
                        footer: {
                            jobRows(hint: state.hint)
                            SmartShiftJobsOfflineNote(store: profileStore)
                        }
                    )
                    SolarLocationInvitationCard(coordinator: coordinator)
                    metadata(response, usesSolar: state.evaluation?.projection == .forecast)
                }
            } else if coordinator.bill.isUnavailable {
                noResponseJobCard
            } else {
                loadingCard
            }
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

    var loadingCard: some View {
        HStack(spacing: 12) {
            ProgressView()
            Text("Loading Smart Shift").foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(22)
        .background(SectionTheme.secondaryGroupedBackground, in: RoundedRectangle(cornerRadius: 20))
    }

    /// Re-run on scroll and when the hero moves without one (banner, job or layout change).
    func heroFrameChanged(_ frame: CGRect) {
        heroTracking.frame = frame
        updateHeroVisibility()
    }

    func updateHeroVisibility() {
        let isVisible = heroTracking.isHeroVisible
        if isVisible != heroIsVisible { heroIsVisible = isVisible }
    }

    /// Prices the selected Job with the solar forecast when it's usable and with
    /// balances held still otherwise, then turns that into the card's copy.
    func smartShiftState(now: Date, timing: LoadTiming, response: MobileBillResponse) -> SmartShiftState {
        let profile = selectedProfile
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
            now: now,
            timing: timing,
            forecast: availability,
            intervals: intervals,
            context: context,
            balanceSourceTime: response.sources.energyDataThrough,
            billingCycleEnd: response.currentBill.cycleEnd,
            currencyCode: currencyCode,
            timeZone: timeZone
        ))
        let evaluation = profile.map(evaluate)
        let screen = SmartShiftPresentation.make(
            profile: profile,
            result: evaluation?.result ?? .init(comparison: nil, unavailableReason: nil),
            forecast: evaluation?.forecast ?? .none,
            refreshUnavailable: coordinator.bill.isUnavailable,
            inputs: .init(timing: timing, now: now, billingCycleEnd: response.currentBill.cycleEnd,
                          currencyCode: currencyCode, timeZone: timeZone)
        )
        // Every saved Job is priced in this same pass, so the hint costs no extra
        // passes; Jobs with no comparison right now are left out.
        var hint: BetterJobHint?
        if let profile, let savings = evaluation?.result.comparison?.savings, !coordinator.bill.isUnavailable {
            let others = profileStore.profiles.filter { $0.id != profile.id }.compactMap { other in
                evaluate(other).result.comparison.map { (other, $0.savings) }
            }
            hint = SmartShiftPresentation.betterJobHint(selectedID: profile.id,
                                                        savingsByJob: [(profile, savings)] + others,
                                                        currencyCode: currencyCode)
        }
        return SmartShiftState(screen: screen, profile: profile, evaluation: evaluation, timing: timing, now: now,
                               billingCycleEnd: response.currentBill.cycleEnd, hint: hint,
                               balanceSourceTime: response.sources.energyDataThrough,
                               intervals: intervals, context: context)
    }

    func detailsSnapshot(_ state: SmartShiftState, verdict: SmartShiftVerdict,
                         selected: SmartShiftChoiceID) -> SmartShiftDetailsSnapshot {
        let comparison = state.evaluation?.result.comparison
        let usedForecast = state.evaluation?.forecast == .ready
        var breakdowns: [CostBreakdown] = []
        var ruledOutNote: String?
        if let comparison, let profile = state.profile {
            breakdowns = SmartShiftPresentation.costBreakdowns(.init(
                comparison: comparison, profile: profile, timing: state.timing, now: state.now,
                billingCycleEnd: state.billingCycleEnd, currencyCode: currencyCode, timeZone: timeZone))
            ruledOutNote = SmartShiftPresentation.ruledOutNote(comparison: comparison,
                                                               profile: profile, timing: state.timing,
                                                               now: state.now, timeZone: timeZone)
        }
        var diagnostics: SmartShiftDiagnostics?
        if let profile = state.profile, let evaluation = state.evaluation {
            diagnostics = SmartShiftDiagnostics(
                siteId: site.id, app: .current, job: profile, now: state.now,
                balanceSourceTime: state.balanceSourceTime,
                billingCycleEnd: state.billingCycleEnd, currencyCode: currencyCode, timeZone: timeZone,
                timing: state.timing,
                evaluation: evaluation, intervals: state.intervals, context: state.context,
                forecastFetchedAt: coordinator.publishedForecastFetchedAt)
        }
        return SmartShiftDetailsSnapshot(
            content: .estimate(verdict, SmartShiftEstimateDetails(
                comparison: comparison,
                rows: SmartShiftPresentation.periodRows(timing: state.timing, currencyCode: currencyCode),
                breakdowns: SmartShiftPresentation.breakdowns(breakdowns, leading: selected),
                ruledOutNote: ruledOutNote,
                forecastFetchedAt: usedForecast ? coordinator.publishedForecastFetchedAt : nil,
                contextAsOf: usedForecast ? coordinator.loadPlanningContext?.asOf : nil)),
            footer: detailsFooter(forecastNotes: verdict.notes, usesSolar: state.evaluation?.projection == .forecast),
            capturedAt: state.now,
            diagnostics: diagnostics
        )
    }

    /// Where the sheet's numbers come from: the bill's dates and freshness, the last calendar sync, the
    /// forecast notes and the forecast's credit when it contributed.
    func detailsFooter(forecastNotes: [SmartShiftVerdict.Note], usesSolar: Bool) -> SmartShiftDetailsFooter {
        var footer = SmartShiftDetailsFooter(
            lastCalendarSync: SmartShiftDetailsFooter.calendarSyncLine(
                coordinator.evCalendarForecast?.lastSyncedAt, timeZoneID: timeZone),
            forecastNotes: forecastNotes,
            attribution: coordinator.attributionDescriptor(usesSolar: usesSolar).map {
                .init(text: $0.attribution, url: $0.attributionURL)
            })
        if let response {
            let cycleStart = DashboardPresentation.date(
                response.currentBill.cycleStart, timeZoneIdentifier: timeZone, dateStyle: .short)
            let cycleEnd = DashboardPresentation.date(
                response.currentBill.cycleEnd, timeZoneIdentifier: timeZone, dateStyle: .short)
            footer.billingCycle = "Billing cycle \(cycleStart) – \(cycleEnd)"
            footer.energyThrough = LoadTimingPresentation.sourceTimeSummary(
                response.sources.energyDataThrough, timeZone: timeZone)
            let calculatedAt = DashboardPresentation.date(
                response.sources.calculatedAt, timeZoneIdentifier: timeZone, dateStyle: .medium, timeStyle: .short)
            footer.calculated = "Calculated \(calculatedAt)"
        }
        return footer
    }

    /// The estimated charge the page shows for this car, when its plan has one.
    func shownCarCharge(for profile: LoadProfile) -> Double? {
        coordinator.evCalendarForecast?.vehicles.first { $0.vehicleJobId == profile.id }?.estimatedSoc.socPct
    }

    /// The selected job's glyph and name. A car shows its charge too; one tap opens the quick editor.
    @ViewBuilder
    var carSummaryRow: some View {
        if let profile = selectedProfile {
            let glyph = JobGlyphs.symbol(for: profile)
            let estSoc = shownCarCharge(for: profile)
            let isEstimated = estSoc != nil
            if let summary = LoadTimingPresentation.carSummary(
                profile,
                estimatedSocPct: estSoc,
                isEstimated: isEstimated
            ) {
                Button {
                    isCarSheetPresented = true
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: glyph).foregroundStyle(.tint)
                        Text(summary).foregroundStyle(.primary)
                        Spacer(minLength: 8)
                        Text("Edit").foregroundStyle(.tint)
                    }
                    .font(.subheadline.weight(.medium))
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(
                    LoadTimingPresentation.carSummaryAccessibilityLabel(
                        profile,
                        estimatedSocPct: estSoc,
                        isEstimated: isEstimated
                    ) ?? summary
                )
                .accessibilityHint("Opens the charge editor")
            } else {
                HStack(spacing: 10) {
                    Image(systemName: glyph).foregroundStyle(.tint)
                    Text(profile.name).foregroundStyle(.primary)
                    Spacer(minLength: 0)
                }
                .font(.subheadline.weight(.medium))
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
        }
    }

    func openCarSettingsEditor() {
        let targetCar = (selectedProfile?.kind == .car ? selectedProfile : nil)
            ?? profileStore.carProfiles.first
        guard let targetCar else {
            isProfileSheetPresented = true
            return
        }
        carEditorError = nil
        editingCarDraft = ProfileDraft(profile: targetCar)
    }

    func carProfileEditorSheet(_ draft: ProfileDraft) -> some View {
        ProfileEditorSheet(
            draft: draft,
            isSaving: false,
            errorMessage: $carEditorError,
            onCancel: { editingCarDraft = nil },
            onSave: saveCarProfileDraft
        )
    }

    private func saveCarProfileDraft(_ draft: ProfileDraft) {
        guard draft.isValid, let id = draft.id else {
            carEditorError = "Enter a name and valid car settings."
            return
        }
        do {
            try profileStore.editProfile(id: id, edit: ProfileEdit(
                name: draft.name, energyKwh: draft.energyKwh, durationHours: draft.durationHours,
                carSettings: draft.carSettings, size: draft.size, actionVerb: draft.actionVerb,
                symbol: draft.symbol, updatesSize: false))
            editingCarDraft = nil
            Task { await coordinator.refreshEvCalendarForecast(forceSync: false, bypassCooldown: true) }
        } catch {
            carEditorError = LoadProfileStore.message(for: error)
        }
    }
}
