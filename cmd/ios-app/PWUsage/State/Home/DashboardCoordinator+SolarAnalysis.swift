import Foundation
import PWUsageCore

enum SolarAnalysisState: Equatable {
    case pending
    case failed
    case ready(SolarAnalysisSnapshot)

    var snapshot: SolarAnalysisSnapshot? {
        guard case .ready(let snapshot) = self else { return nil }
        return snapshot
    }
}

extension DashboardCoordinator {
    var usesServerSolarAnalysis: Bool { api is any SolarAnalysisAPI }

    func restoreSolarAnalysis() {
        guard usesServerSolarAnalysis, let scope = solarScope,
              let snapshot = solarAnalysisStore.snapshot(for: scope) else {
            solarAnalysis = .pending
            return
        }
        solarAnalysis = .ready(snapshot)
    }

    /// Refresh while the user has an analysis surface open, including when the first result is pending.
    func keepSolarAnalysisCurrent() async {
        guard usesServerSolarAnalysis else { return }
        let generation = siteGeneration
        while !Task.isCancelled, generation == siteGeneration {
            await refreshSolarAnalysis()
            do { try await Task.sleep(for: .seconds(60)) } catch { return }
        }
    }

    func refreshSolarAnalysis() async {
        guard let api = api as? any SolarAnalysisAPI, let scope = solarScope,
              canRequestAccountData, !Task.isCancelled else { return }
        if let solarAnalysisTask {
            await solarAnalysisTask.value
            return
        }
        let generation = siteGeneration
        let task = Task { [weak self] in
            guard let self else { return }
            await loadSolarAnalysis(api, scope: scope, generation: generation)
        }
        solarAnalysisTask = task
        await task.value
    }

    private func loadSolarAnalysis(
        _ api: any SolarAnalysisAPI, scope: SolarForecastSiteScope, generation: Int
    ) async {
        defer { if generation == siteGeneration { solarAnalysisTask = nil } }
        do {
            let snapshot = try await api.fetchSolarAnalysis(siteID: scope.siteID)
            guard canPublishSolarAnalysis(generation: generation) else { return }
            if let snapshot {
                try? solarAnalysisStore.save(snapshot, for: scope)
                solarAnalysis = .ready(snapshot)
            } else if solarAnalysis.snapshot == nil {
                solarAnalysis = .pending
            }
        } catch {
            guard canPublishSolarAnalysis(generation: generation) else { return }
            if case PWUsageAPIError.signInRequired = error {
                try? solarAnalysisStore.remove(for: scope)
                solarAnalysis = .failed
            } else if solarAnalysis.snapshot == nil {
                solarAnalysis = .failed
            }
        }
    }

    private func canPublishSolarAnalysis(generation: Int) -> Bool {
        generation == siteGeneration && canRequestAccountData && !Task.isCancelled
    }

    var hasUnreadSolarAnalysisFinding: Bool {
        guard let key = seenSolarAnalysisKey,
              let report = solarAnalysis.snapshot?.solarHealth?.report else { return false }
        let seen = Set(UserDefaults.standard.stringArray(forKey: key) ?? [])
        return report.visibleFindings.contains { !seen.contains($0.id) }
    }

    func markSolarAnalysisFindingsSeen() {
        guard let key = seenSolarAnalysisKey, let report = solarAnalysis.snapshot?.solarHealth?.report else { return }
        // The unread dot reads UserDefaults, so tell views showing it that it changed.
        objectWillChange.send()
        UserDefaults.standard.set(report.visibleFindings.map(\.id), forKey: key)
    }

    private var seenSolarAnalysisKey: String? {
        solarScope.map { SolarHealthModel.seenKeyPrefix + $0.storageHash }
    }
}
