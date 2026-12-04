import Foundation
import PWUsageCore

extension DashboardCoordinator {
    func performToday(siteID: String, generation: Int, mode: SiteTodayRefreshRequest.Mode) async {
        defer {
            if generation == siteGeneration {
                todayTask = nil
                todayTaskImportsHistory = false
            }
        }
        todayRequestsSent += 1
        do {
            let request = SiteTodayRefreshRequest(mode: mode, knownEtag: reusableTodayEtag(at: now()))
            let response = try await api.refreshToday(siteID: siteID, request: request)
            guard canPublishToday(generation: generation) else { return }
            await publishToday(response, siteID: siteID, generation: generation)
            if response.status == .pending {
                await checkPendingHistory(siteID: siteID, generation: generation)
            }
            guard canPublishToday(generation: generation) else { return }
            recordAttempt(.today)
        } catch {
            // This task's own cancellation is not a failure, whatever error the
            // transport surfaced. A cancellation the app did not cause is real.
            guard !isAbandonedRequest() else { return }
            guard generation == siteGeneration else { return }
            recordAttempt(.today)
            handle(error, generation: generation, endpoint: .today)
        }
    }

    private func reusableTodayEtag(at date: Date) -> String? {
        guard let existing = today.response, let etag = existing.etag, !etag.isEmpty else { return nil }
        let currentLocalDate = SiteTimeZone(existing.timeZone).localDayString(for: date)
        guard existing.localDate == currentLocalDate else { return nil }
        return etag
    }

    private func canPublishToday(generation: Int) -> Bool {
        generation == siteGeneration && canRequestAccountData && !Task.isCancelled
    }

    private func checkPendingHistory(siteID: String, generation: Int) async {
        for delay in pendingHistoryCheckDelays {
            guard isForeground else { return }
            do {
                // Give the active writer time to finish, then make a read-only check.
                try await Task.sleep(for: delay)
                guard isForeground, canPublishToday(generation: generation) else { return }
                let request = SiteTodayRefreshRequest.checkOnly(knownEtag: reusableTodayEtag(at: now()))
                let response = try await api.refreshToday(siteID: siteID, request: request)
                guard isForeground, canPublishToday(generation: generation) else { return }
                await publishToday(response, siteID: siteID, generation: generation)
                guard response.status == .pending else { return }
            } catch {
                handlePendingCheckFailure(error, generation: generation)
                return
            }
        }
    }

    private func handlePendingCheckFailure(_ error: any Error, generation: Int) {
        guard isForeground, canPublishToday(generation: generation),
              let failure = error as? PWUsageAPIError else { return }
        // The pending response is still usable on transient failure.
        switch failure {
        case .signInRequired, .requestRejected(statusCode: 409, message: "TESLA_CONNECTION_REQUIRED"):
            handle(failure, generation: generation, endpoint: .today)
        default: break
        }
    }

    private func publishToday(
        _ response: SiteTodayRefreshResponse,
        siteID: String,
        generation: Int
    ) async {
        let successTime = now()
        let expectedLocalDate = SiteTimeZone(response.timeZone).localDayString(for: successTime)
        let previous = today.response
        let resolvedDay: SiteDayRecord? = response.unchanged
            ? (previous?.localDate == expectedLocalDate ? previous?.day : nil)
            : response.day
        let resolvedEtag = response.unchanged ? (response.etag ?? previous?.etag) : response.etag
        let localDate = resolvedDay?.day ?? expectedLocalDate

        if historyDidAdvance(in: response, day: resolvedDay, etag: resolvedEtag, previous: previous) {
            historyGeneration += 1
        }

        let isFirstToday = previous == nil || today.isRestored
        today.response = SiteTodayState(
            timeZone: response.timeZone,
            localDate: localDate,
            status: response.status,
            day: resolvedDay,
            etag: resolvedEtag,
            checkedAt: successTime
        )
        today.lastSuccess = successTime
        today.isRestored = false
        today.isUnavailable = false
        today.freshReadingWait = nil
        teslaConnectionRestored()

        siteStore?.storeToday(
            SiteStoreSnapshot.TodayRecord(
                timeZoneIdentifier: response.timeZone.identifier,
                localDate: localDate,
                status: response.status,
                day: resolvedDay,
                etag: resolvedEtag,
                savedAt: successTime,
                checkedAt: successTime
            ),
            for: siteID
        )

        if !response.unchanged, let day = resolvedDay, day.status != .missing {
            if let flowDay = EnergyFlowDay(record: day) {
                todayFlowDay = flowDay
            }
            guard await mergeTodayHistory(day, timeZone: response.timeZone, generation: generation) else {
                return
            }
        } else if isFirstToday || todayFlowDayIsFromEarlierDay {
            Task { await refreshTodayFlowDay() }
        }
        if isFirstToday { loadTodayForecastIfMissing() }
    }

    private func mergeTodayHistory(_ day: SiteDayRecord, timeZone: TimeZone, generation: Int) async -> Bool {
        guard let scope = solarScope else { return true }
        let merged = (try? await history.merge(day: day, timeZone: timeZone, scope: scope)) != nil
        guard canPublishToday(generation: generation) else { return false }
        if merged, !usesServerSolarAnalysis {
            await refreshSavings()
            guard canPublishToday(generation: generation) else { return false }
        }
        return true
    }

    private func historyDidAdvance(
        in response: SiteTodayRefreshResponse,
        day: SiteDayRecord?,
        etag: String?,
        previous: SiteTodayState?
    ) -> Bool {
        if response.status == .changed { return true }
        let through = day.flatMap { TodayEnergySummary(day: $0).energyDataThrough }
        if let through,
           let billResponse = bill.response,
           through > (billResponse.sources.energyDataThrough ?? .distantPast) {
            return true
        }
        guard let previous else { return false }
        let previousThrough = previous.day.flatMap { TodayEnergySummary(day: $0).energyDataThrough }
        if !response.unchanged, previousThrough != through { return true }
        return !response.unchanged && etag != nil && previous.etag != nil && etag != previous.etag
    }
}
