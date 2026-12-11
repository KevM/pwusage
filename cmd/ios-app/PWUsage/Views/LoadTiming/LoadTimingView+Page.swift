import PWUsageCore
import SwiftUI

/// The shared page for the open job: notice, answer, battery, then its trips or start times.
extension LoadTimingView {
    func page(_ pass: SmartShiftPass, answer: SmartShiftAnswer) -> some View {
        let refresh = SmartShiftRefreshTimes.next(
            comparison: pass.priced.plan == nil ? pass.priced.evaluation?.result.comparison : nil,
            plan: pass.priced.plan, planExpiry: coordinator.evForecastState.nextPlanExpiry(now: pass.now),
            now: pass.now)
        return SmartShiftPage(onScrollOffsetChange: scrollOffsetChanged) {
            primary(pass, answer: answer)
        } supporting: {
            supporting(pass)
        } footer: {
            let snapshot = detailsSnapshotBuilder(pass)
            SmartShiftDetailsRow { detailsSnapshot = snapshot() }
        }
        // A new job starts at the top, with a headline to track.
        .id(pass.job.id)
        // The counter is part of the id, so a scheduled refresh re-runs the pass and re-arms the task.
        .task(id: RefreshKey(dueAt: refresh, count: staleRefreshes)) {
            guard let refresh else { return }
            // A second past the boundary, so the next pass sees it as passed.
            let delay = max(0, refresh.timeIntervalSinceNow) + 1
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            // A plan that has run out is asked for again. The request lives on its own: this task ends with
            // the page, which gives way to the loading page the moment the plan is judged expired.
            Task { await coordinator.refetchExpiredEvForecast() }
            staleRefreshes &+= 1
        }
    }

    // MARK: - Primary

    @ViewBuilder
    private func primary(_ pass: SmartShiftPass, answer: SmartShiftAnswer) -> some View {
        if let notice = notice(for: pass) {
            SmartShiftNoticeView(
                notice: notice,
                onOpenCalendarSettings: { isCalendarSettingsPresented = true },
                onConfirmCharge: confirmCharge,
                onDismissCharge: { prompt in
                    Task { await coordinator.dismissDetectedEvCharge(chargeEndedAt: prompt.chargeEndedAt) }
                })
        }
        SmartShiftAnswerCard(answer: answer, onRemind: remindAction(for: pass.job))
            .onGeometryChange(for: CGRect.self) {
                $0.frame(in: .named(SmartShiftPageLayout.scrollSpace))
            } action: {
                // The bar's answer and the headline's frame belong to this job from the first measurement.
                if barAnswer.ownerJobID != pass.job.id { barAnswer.claim(for: pass.job.id) }
                heroFrameChanged($0)
            }
            .onChange(of: answer.headline, initial: true) { _, headline in
                barAnswer.show(headline, for: pass.job.id)
            }
            .onDisappear {
                // After a switch the new page may have set these first; only the leaving job's own go.
                if barAnswer.release(for: pass.job.id) { heroTracking.frame = .zero }
            }
        batteryCard(pass)
        SmartShiftJobsOfflineNote(store: profileStore)
    }

    @ViewBuilder
    private func batteryCard(_ pass: SmartShiftPass) -> some View {
        if let level = SmartShiftBatteryLevel(profile: pass.job, plan: batteryPlan(for: pass)) {
            SmartShiftBatteryCard(level: level) {
                // The sheet opens on the level the card shows, not the job's older saved one.
                let shown = batteryPlan(for: pass) == nil ? nil : level.percent
                openCarSheet(for: pass.job, shownCharge: shown)
            }
        }
    }

    /// The open car's own plan, for its battery level: the one behind the answer, or a loaded forecast's.
    /// Never another car's.
    private func batteryPlan(for pass: SmartShiftPass) -> EvVehicleChargePlan? {
        if let plan = pass.priced.plan { return plan }
        // A loaded plan that has run out says nothing about the battery now.
        guard let forecast = coordinator.loadedEvForecast,
              forecast.isCurrent(for: pass.job.id, savedAt: forecast.generatedDate ?? pass.now, now: pass.now)
        else { return nil }
        return forecast.vehicles.first { $0.vehicleJobId == pass.job.id }
    }

    private func remindAction(for job: LoadProfile) -> (() -> Void)? {
        guard job.kind == .car, coordinator.loadedEvForecast?.hasCalendars == true,
              coordinator.evNotificationStatus == .notDetermined else { return nil }
        return { Task { await coordinator.enableEvChargeNotifications() } }
    }

    // MARK: - Notices

    private func notice(for pass: SmartShiftPass) -> SmartShiftNotice? {
        let isCar = pass.job.kind == .car
        let problem = isCar ? coordinator.evCalendarForecast.flatMap(calendarProblem) : nil
        return SmartShiftNotice.first(
            isOutOfDate: isCar && SmartShiftNotice.isOutOfDate(
                state: coordinator.evForecastState, refreshFailed: coordinator.evForecastRefreshFailed),
            calendarProblem: problem,
            detected: coordinator.loadedEvForecast?.detectedCharge)
    }

    private func calendarProblem(in forecast: EvCalendarForecast) -> String? {
        forecast.subscriptions
            .map { EvCalendarSyncStatusPresentation.summary(for: $0.lastStatus) }
            .first(where: \.isProblem)?.label
    }

    private func confirmCharge(_ candidate: EvDetectedChargeCandidate, _ prompt: EvDetectedChargePrompt) {
        Task {
            let confirmed = await coordinator.confirmDetectedEvCharge(
                vehicleJobID: candidate.vehicleJobId, socPct: candidate.estimatedSocPct,
                chargeEndedAt: prompt.chargeEndedAt)
            if confirmed { await profileStore.refresh() }
        }
    }

    // MARK: - Supporting

    /// A car's trips when its server plan answers; otherwise the start times, then the one prompt that fits.
    @ViewBuilder
    private func supporting(_ pass: SmartShiftPass) -> some View {
        if pass.priced.plan != nil {
            tripsSection(pass.job)
        } else if let verdict = pass.verdict {
            SmartShiftStartTimesSection(choices: verdict.choices, suggested: verdict.choices.first?.id ?? .recommended)
        }
        // A car with a calendar but an on-device answer still reaches its trips.
        if pass.job.kind == .car, pass.priced.plan == nil, coordinator.evCalendarForecast?.hasCalendars == true {
            SmartShiftSeeAllTripsCard { isTripsSheetPresented = true }
        }
        carPrompt(pass)
        SolarLocationInvitationCard(coordinator: coordinator)
    }

    private func tripsSection(_ job: LoadProfile) -> some View {
        SmartShiftTripsSection(
            summary: EvTripSummary(trips: coordinator.evTrips, jobID: job.id, now: Date()),
            timeZoneID: coordinator.evCalendarForecast?.timeZone ?? timeZone,
            onSeeAll: { isTripsSheetPresented = true })
    }

    /// An estimate for a car says why it isn't the plan: no efficiency set, or no calendar linked yet.
    @ViewBuilder
    private func carPrompt(_ pass: SmartShiftPass) -> some View {
        if pass.job.kind == .car, pass.priced.plan == nil, let forecast = coordinator.evCalendarForecast {
            if !forecast.hasCalendars {
                SmartShiftCalendarInvitation { isCalendarSettingsPresented = true }
            } else if forecast.vehicles.first(where: { $0.vehicleJobId == pass.job.id })?.status
                == "missing_efficiency" {
                SmartShiftEfficiencyPrompt { openJobEditor() }
            }
        }
    }
}
