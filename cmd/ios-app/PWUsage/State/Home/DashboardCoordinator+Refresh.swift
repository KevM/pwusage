import Combine
import Foundation
import PWUsageCore

extension DashboardCoordinator {
    /// Called by the foreground timer and lifecycle events. Missed intervals collapse to one request.
    func refreshDue() async {
        await refreshAll(trigger: .scheduled)
    }

    /// Refreshes live power readings followed by today's history and bill estimates.
    func refreshAll(
        trigger: RefreshTrigger, revalidatingHistory: Bool = false, showingBillEarly: Bool = false
    ) async {
        let generation = siteGeneration
        guard canStillRefresh(trigger: trigger, generation: generation) else { return }
        let historyAtStart = historyGeneration
        let todayRequestsAtStart = todayRequestsSent
        let billAttemptsAtStart = billAttempts
        if trigger == .userGesture {
            manualRefreshCount += 1
            retryFailedWaits(at: now())
        }
        defer { finishRefresh(trigger: trigger, generation: generation) }
        let billWasFetching = billTask != nil
        if showingBillEarly, bill.response == nil {
            launchBillTaskIfNeeded(trigger: trigger, requestTime: now(), generation: generation)
        }
        await refreshPower(force: trigger.skipsCadence)
        guard canStillRefresh(trigger: trigger, generation: generation) else { return }
        if trigger == .userGesture {
            await waitForTodayTaskWithoutImport(generation: generation)
            guard canStillRefresh(trigger: trigger, generation: generation) else { return }
        }
        let requestTime = now()

        startTodayTaskIfNeeded(
            trigger: trigger, generation: generation,
            revalidatingHistory: revalidatingHistory, historyAtStart: historyAtStart,
            todayRequestsAtStart: todayRequestsAtStart
        )
        guard await waitForRequest(todayTask) else { return }
        guard canStillRefresh(trigger: trigger, generation: generation) else { return }

        let waitsForBill = await reconcileBillAfterToday(
            trigger: trigger, requestTime: requestTime,
            billStartedDuringRefresh: billWasFetching || billAttempts > billAttemptsAtStart,
            billNeedsRecovery: hasNewBillInputs(since: historyAtStart),
            generation: generation
        )
        await finishBillAndTariffSync(waitsForBill: waitsForBill, generation: generation)
    }

    private func finishBillAndTariffSync(waitsForBill: Bool, generation: Int) async {
        if !waitsForBill || billTask == nil {
            ensureTariffTimelineIfNeeded(generation: generation)
        }
        if waitsForBill {
            _ = await waitForRequest(billTask)
        }
        _ = await waitForRequest(tariffsTask)
    }

    private func finishRefresh(trigger: RefreshTrigger, generation: Int) {
        guard generation == siteGeneration else { return }
        if trigger == .userGesture { manualRefreshCount -= 1 }
        if canRequestAccountData, manualRefreshCount == 0,
           todayTask == nil, billTask == nil, tariffsTask == nil, !Task.isCancelled {
            refreshSettled = true
        }
    }

    /// A poll already running may answer without forcing an import. A pull must
    /// not settle for that, so it lets the poll finish and sends its own.
    private func waitForTodayTaskWithoutImport(generation: Int) async {
        while generation == siteGeneration, !todayTaskImportsHistory, let todayTask {
            guard await waitForRequest(todayTask) else { return }
        }
    }

    private func startTodayTaskIfNeeded(
        trigger: RefreshTrigger, generation: Int, revalidatingHistory: Bool, historyAtStart: Int,
        todayRequestsAtStart: Int
    ) {
        guard todayTask == nil else { return }
        // Only a pull needs its own import; any other refresh is answered by a Today request that
        // started while it waited on live power, even one that already finished.
        if trigger != .userGesture, todayRequestsSent > todayRequestsAtStart { return }
        if trigger == .userGesture, historyGeneration > historyAtStart,
           today.response?.status == .changed { return }
        let through = todayEnergyDataThrough
        let historyIsStale = through.map { now().timeIntervalSince($0) > 60 * 60 } ?? true
        let importIsPending = today.response?.status == .pending
        let usesShortInterval = (revalidatingHistory && historyIsStale) || importIsPending
        let interval = usesShortInterval ? Self.liveInterval : Self.summaryInterval
        guard trigger.skipsCadence || todayAwaitsFetch
            || today.cadence.isDue(at: cadenceNow(), interval: .seconds(interval)) else { return }
        refreshSettled = false
        let siteID = selectedSiteID
        let importsHistory = trigger == .userGesture
        let mode: SiteTodayRefreshRequest.Mode = importsHistory ? .force : .automatic
        todayTaskImportsHistory = importsHistory
        todayTask = Task { await performToday(siteID: siteID, generation: generation, mode: mode) }
    }

    private func hasNewBillInputs(since historyAtStart: Int) -> Bool {
        guard historyGeneration > historyAtStart, latestBillHistoryGeneration < historyGeneration,
              !today.isUnavailable, let response = today.response else { return false }
        if response.status == .changed { return true }
        guard let todayThrough = todayEnergyDataThrough else { return false }
        return todayThrough > (bill.response?.sources.energyDataThrough ?? .distantPast)
    }

    /// Reconciles the bill request against the today refresh that just ran. Returns false
    /// when the caller must stop without waiting on the bill task.
    private func reconcileBillAfterToday(
        trigger: RefreshTrigger,
        requestTime: Date,
        billStartedDuringRefresh: Bool,
        billNeedsRecovery: Bool,
        generation: Int
    ) async -> Bool {
        // A pull waiting for the scheduled summary owns the bill check that
        // follows it. Recalculating here could bill both sides of that import.
        guard trigger != .scheduled || manualRefreshCount == 0 else { return false }
        if !billStartedDuringRefresh {
            let billTrigger = billNeedsRecovery ? .automaticRecovery : trigger
            launchBillTaskIfNeeded(trigger: billTrigger, requestTime: requestTime, generation: generation)
        } else if latestBillHistoryGeneration < historyGeneration {
            // Another caller attempted the bill while today was still importing
            // history, so that bill is stale. Let it finish, then recalculate
            // once, whichever waiting refresh gets here first.
            _ = await waitForRequest(billTask)
            // Cancellation is deliberately not checked here: the waiter already
            // committed to recalculating the stale bill, and abandoning it would
            // leave the billed history stale for a full cadence window.
            guard canStillReconcile(trigger: trigger, generation: generation),
                  trigger != .scheduled || manualRefreshCount == 0 else { return false }
            if latestBillHistoryGeneration < historyGeneration {
                launchBillTaskIfNeeded(trigger: .userGesture, requestTime: now(), generation: generation)
            }
        }
        return true
    }

    private func ensureTariffTimelineIfNeeded(generation: Int) {
        guard tariffsTask == nil, canFetchTariffs, canRequestAccountData,
              activeTariffTimeline == nil || tariffsAwaitsFetch else { return }
        let siteID = selectedSiteID
        tariffsTask = Task {
            defer { if generation == siteGeneration { tariffsTask = nil } }
            _ = try? await revalidateTariffTimeline()
            guard generation == siteGeneration, siteID == selectedSiteID else { return }
        }
    }

    /// Account, site and foreground still match the refresh that is running.
    /// Cancellation is deliberately absent: a cancelled waiter still finishes
    /// work it already committed to, such as a stale-bill recalculation.
    func canStillReconcile(trigger: RefreshTrigger, generation: Int) -> Bool {
        guard canRequestAccountData, generation == siteGeneration else { return false }
        return trigger != .scheduled || isForeground
    }

    func canStillRefresh(trigger: RefreshTrigger, generation: Int) -> Bool {
        // A cancelled caller (a refreshable view going away, a timer loop
        // stopping) must not start the next leg of the refresh.
        canStillReconcile(trigger: trigger, generation: generation) && !Task.isCancelled
    }

    /// Refreshes the bill estimate, subject to the trigger's cadence.
    func refreshBill(trigger: RefreshTrigger) async {
        guard canRequestAccountData else { return }
        if trigger == .scheduled {
            guard isForeground else { return }
        }
        let generation = siteGeneration
        if trigger == .screenAppearance, billTask == nil {
            await waitForPendingToday()
            guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled else { return }
        }
        let requestTime = now()

        launchBillTaskIfNeeded(trigger: trigger, requestTime: requestTime, generation: generation)

        _ = await waitForRequest(billTask)
    }

    /// Refreshes the bill after its billing day or tariff inputs changed. A request
    /// already running was computed from the old inputs, so it is dropped and a fresh one runs.
    func refreshBillDiscardingRunning() async {
        let generation = siteGeneration
        if let running = billTask {
            running.cancel()
            await running.value
        }
        guard generation == siteGeneration, !Task.isCancelled else { return }
        await refreshBill(trigger: .userGesture)
    }

    private func launchBillTaskIfNeeded(trigger: RefreshTrigger, requestTime: Date, generation: Int) {
        guard billTask == nil else { return }
        let cadence = cadenceNow()
        let due: Bool
        switch trigger {
        case .userGesture, .automaticRecovery: due = true
        case .screenAppearance:
            due = billAwaitsFetch || bill.cadence.isDue(at: cadence, interval: .seconds(Self.billMinimumInterval))
        case .scheduled:
            due = billAwaitsFetch || bill.cadence.isDue(at: cadence, interval: .seconds(Self.billInterval))
                || (energyDataIsAgingForForecast(at: requestTime)
                    && bill.cadence.isDue(at: cadence, interval: .seconds(Self.billMinimumInterval)))
        }
        guard due else { return }
        billAttempts += 1
        latestBillHistoryGeneration = historyGeneration
        let siteID = selectedSiteID
        billTask = Task { await performBill(siteID: siteID, generation: generation) }
    }

    /// A forecast is available and measured energy is nearly too old for the comparison.
    func energyDataIsAgingForForecast(at date: Date) -> Bool {
        guard forecastConnectionForConsumers == .ready,
              let through = bill.response?.sources.energyDataThrough else { return false }
        return date.timeIntervalSince(through) >= Self.forecastEnergyDataRefreshAge
    }

    /// Whether the bill response on hand was fetched inside the appearance floor.
    func billIsFresh(at date: Date) -> Bool {
        guard let lastSuccess = bill.lastSuccess else { return false }
        let age = date.timeIntervalSince(lastSuccess)
        return age >= 0 && age < Self.billMinimumInterval
    }

    func refreshPower(force: Bool) async {
        guard canRequestAccountData else { return }
        if let powerTask {
            _ = await waitForRequest(powerTask)
            return
        }
        let due = power.cadence.isDue(at: cadenceNow(), interval: .seconds(Self.livePowerInterval))
        guard force || ((due || powerAwaitsFetch) && livePowerIsVisible) else { return }
        let generation = siteGeneration
        let siteID = selectedSiteID
        powerTask = Task {
            defer { if generation == siteGeneration { powerTask = nil } }
            do {
                let response = try await api.fetchLivePower(siteID: siteID).validating(siteID: siteID)
                guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled else { return }
                let successTime = now()
                power.response = response
                power.lastSuccess = successTime
                power.isRestored = false
                recordAttempt(.power)
                power.isUnavailable = false
                power.freshReadingWait = nil
                let persistPower = siteStore?.power(siteID: siteID) == nil || !isForeground
                siteStore?.storePower(response, at: successTime, persistToDisk: persistPower)
                teslaConnectionRestored()
            } catch {
                guard !isAbandonedRequest() else { return }
                guard generation == siteGeneration, canRequestAccountData else { return }
                recordAttempt(.power)
                handle(error, generation: generation, endpoint: .power)
            }
        }
        _ = await waitForRequest(powerTask)
    }

    /// Live power polls only while a selected screen shows it. Returning to one
    /// fetches a reading that fell due in the meantime, without waiting for the timer.
    func livePowerVisibilityChanged(_ isVisible: Bool) {
        guard isVisible != livePowerIsVisible else { return }
        livePowerIsVisible = isVisible
        guard isVisible, isForeground else { return }
        Task { await refreshPower(force: false) }
    }

    enum Endpoint { case today, bill, power, tariffs }

    func handle(_ error: Error, generation: Int, endpoint: Endpoint) {
        guard generation == siteGeneration else { return }
        if error as? PWUsageAPIError == .signInRequired {
            authenticationInvalidated()
            requiresSignIn = true
            isForeground = false
            stopTimer()
            return
        }
        if error as? PWUsageAPIError == .requestRejected(statusCode: 409, message: "TESLA_CONNECTION_REQUIRED") {
            requiresTeslaReconnect = true
            batteryHold.failure = .needsReauthentication
        }
        switch endpoint {
        case .today:
            today.isUnavailable = true
        case .bill:
            bill.isUnavailable = true
        case .power:
            power.isUnavailable = true
        case .tariffs:
            tariffs.isUnavailable = true
        }
        markWaitFailed(endpoint)
    }

    func teslaConnectionRestored() {
        guard !requiresTeslaCommandReauthorization else { return }
        if requiresTeslaReconnect, batteryHold.failure == .needsReauthentication {
            batteryHold.failure = nil
        }
        requiresTeslaReconnect = false
    }

    /// Records a completed attempt on the endpoint's monotonic cadence. Callers
    /// record after a request finishes and never for an abandoned one, so a
    /// cancelled request cannot consume a retry window.
    func recordAttempt(_ endpoint: Endpoint) {
        let cadence = cadenceNow()
        switch endpoint {
        case .today:
            today.cadence.recordAttempt(at: cadence)
        case .bill:
            bill.cadence.recordAttempt(at: cadence)
        case .power:
            power.cadence.recordAttempt(at: cadence)
        case .tariffs:
            tariffs.cadence.recordAttempt(at: cadence)
        }
    }

    private func waitForRequest(_ task: Task<Void, Never>?) async -> Bool {
        guard let task else { return !Task.isCancelled }
        await task.value
        return !Task.isCancelled
    }

    func isAbandonedRequest() -> Bool {
        Task.isCancelled
    }

    func startTimer() {
        guard timerTask == nil, let timerInterval else { return }
        let token = UUID()
        timerTaskToken = token
        timerTask = Task { [weak self] in
            defer { self?.timerTaskDidExit(token: token) }
            while !Task.isCancelled {
                do {
                    try await Task.sleep(for: timerInterval)
                } catch {
                    return
                }
                guard let self, isForeground, canRequestAccountData else { return }
                await refreshDue()
            }
        }
    }

    func stopTimer() {
        timerTask?.cancel()
        timerTask = nil
        timerTaskToken = nil
    }

    func timerTaskDidExit(token: UUID) {
        guard timerTaskToken == token else { return }
        timerTask = nil
        timerTaskToken = nil
    }

    /// The one place that drops in-flight endpoint requests. Both site switches
    /// and sign-out need it, and the task handles must be nil'd as well as
    /// cancelled so the next trigger does not join a doomed request.
    func cancelInFlightRequests() {
        todayTask?.cancel()
        powerTask?.cancel()
        billTask?.cancel()
        tariffsTask?.cancel()
        flowSyncTask?.cancel()
        solarAnalysisTask?.cancel()
        evCalendarTask?.cancel()
        todayTask = nil
        todayTaskImportsHistory = false
        // Not cancelled: its generation is already stale, and it stops at the next check.
        raiseRefreshTask = nil
        manualRefreshCount = 0
        powerTask = nil
        billTask = nil
        tariffsTask = nil
        flowSyncTask = nil
        solarAnalysisTask = nil
        evCalendarTask = nil
    }
}
