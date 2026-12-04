import Foundation
import PWUsageCore

extension DashboardCoordinator {
    func presentedSavings(forCycle cycle: SavingsCycle? = nil) -> SavingsState {
        guard usesServerSolarAnalysis else { return savings }
        if solarAnalysis == .failed { return .notReady(.serverUnavailable) }
        guard let snapshot = solarAnalysis.snapshot else { return .notReady(.serverPending) }
        switch snapshot.savingsUnavailable {
        case .repricing: return .notReady(.repricing)
        case .noHistory: return .notReady(.flowsMissing)
        case .noRatePlan: return .notReady(.noTimeline)
        case .noFixedComparisonPlan: return .notReady(.noReferencePlan)
        case nil: break
        }
        guard let result = snapshot.savings else { return .notReady(.serverPending) }
        if let cycle, result.cycleStart != cycle.start || result.cycleEnd != cycle.end {
            return .notReady(.serverPending)
        }
        return .server(result)
    }

    /// Recomputes cached savings from `overrideTimeline` (if provided) or the stored rate-plan timeline.
    func refreshSavings(timeline overrideTimeline: SiteTariffsTimelineResponse? = nil) async {
        let siteID = selectedSiteID
        let generation = siteGeneration
        guard let scope = tariffScope(siteID: siteID) else {
            savingsTimeline = nil
            savings = .notReady(.noTimeline)
            return
        }
        var timeline = overrideTimeline
        if timeline == nil {
            timeline = await savedTimeline(for: scope)?.timeline ?? savingsTimeline
        }
        if timeline == nil, canRequestAccountData {
            timeline = try? await revalidateTariffTimeline()
        }
        guard !Task.isCancelled, siteGeneration == generation else { return }
        savingsTimeline = timeline
        guard !usesServerSolarAnalysis else { return }
        let updated = await savingsModel.refresh(
            scope: scope,
            timeline: timeline,
            billingDay: billingDay,
            now: now()
        )
        guard !Task.isCancelled, siteGeneration == generation else { return }
        savings = updated
    }

    func syncSavingsFlows(for response: MobileBillResponse, generation: Int) async {
        guard !usesServerSolarAnalysis, let accountScopeID,
              let timeZone = TimeZone(identifier: response.site.timezone) else { return }
        let bill = response.currentBill
        guard bill.cycleStart < bill.cycleEnd else { return }
        await syncSavingsFlowsIfNeeded(
            scope: SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: response.site.id),
            timeZone: timeZone,
            cycle: DateInterval(start: bill.cycleStart, end: bill.cycleEnd),
            expectedThrough: response.sources.energyDataThrough,
            generation: generation
        )
    }

    private func syncSavingsFlowsIfNeeded(
        scope: SolarForecastSiteScope,
        timeZone: TimeZone,
        cycle: DateInterval,
        expectedThrough: Date?,
        generation: Int
    ) async {
        guard flowSyncTask == nil,
              let solarAPI = api as? any SiteDaysAPI else { return }
        let cycleStartDay = SolarHistoryStore.dayString(cycle.start, timeZone: timeZone)
        let currentNow = now()
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let minimumThrough = calendar.startOfDay(for: currentNow).addingTimeInterval(-300)
        let hasCoveredCycle = (try? await history.hasSyncedFlows(
            covering: cycleStartDay, through: minimumThrough, scope: scope
        )) ?? false
        let flowDays = try? await history.flowDays(scope: scope, from: cycle.start, to: cycle.end)
        let oldestMissing = try? await history.oldestDayMissingFlows(scope: scope)
        let localThrough = flowDays.flatMap {
            Self.latestFlowReading(in: $0, cycle: cycle)
        }
        let isBehindServer = if let expectedThrough {
            localThrough.map { $0 < expectedThrough } ?? true
        } else {
            false
        }
        guard generation == siteGeneration, canRequestAccountData, !Task.isCancelled,
              flowSyncTask == nil else { return }
        let needsSync = !hasCoveredCycle
            || flowDays == nil || flowDays?.isEmpty == true
            || oldestMissing != nil || isBehindServer
        guard needsSync else { return }
        flowSyncTask = Task { [weak self] in
            defer {
                if let self, generation == siteGeneration {
                    flowSyncTask = nil
                }
            }
            _ = try? await self?.history.syncFlows(
                scope: scope,
                api: solarAPI,
                cycleStartDay: cycleStartDay,
                now: currentNow
            )
            if let self, generation == siteGeneration, !Task.isCancelled {
                await refreshSavings()
                await refreshTodayFlowDay()
            }
        }
    }

    private static func latestFlowReading(in days: [EnergyFlowDay], cycle: DateInterval) -> Date? {
        var latest: Date?
        for day in days {
            for (index, reading) in day.gridWh.enumerated() where reading != nil {
                let instant = day.dayStart.addingTimeInterval(TimeInterval(index) * 300)
                guard instant >= cycle.start, instant < cycle.end else { continue }
                latest = max(latest ?? instant, instant)
            }
        }
        return latest
    }

    /// Saves the system costs and recomputes savings from the returned timeline; returns an error message on failure.
    func saveSystemCosts(_ request: SystemCostsWriteRequest) async -> String? {
        do {
            let timeline = try await putSystemCosts(request)
            await refreshSavings(timeline: timeline)
            await refreshSolarAnalysis()
            return nil
        } catch {
            return error.localizedDescription
        }
    }
}
