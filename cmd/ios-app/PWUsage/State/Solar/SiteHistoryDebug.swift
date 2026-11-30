import Foundation
import PWUsageCore
import SwiftUI

/// Debug-build controls on Site History, for watching a real import from scratch. Created only
/// in Debug builds; Release never shows them.
struct SiteHistoryDebugActions {
    let scope: SolarForecastSiteScope
    /// Restarts the server's onboarding and forgets this site's on-device history.
    let reset: @MainActor () async -> Void
    /// Plays the reveal again on this phone only; the server's flag is untouched.
    let replayReveal: @MainActor () async -> Void
    /// Runs the solar health pass on the site's stored history and returns a summary.
    let runHealthPass: @MainActor () async -> String
}

#if DEBUG
    extension PWUsageAppModel {
        /// The server restarts the selected site's onboarding ("Forget onboarding progress"), and its
        /// on-device solar history is forgotten; the server's history, the layout and other sites stay.
        func resetSiteHistoryOnDevice() async {
            guard let siteHistory, let accountScopeID, let selectedSiteID else { return }
            let scope = SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: selectedSiteID)
            solarProgress.restart()
            await siteHistory.forget(scope: scope)
            try? await solarHistory.remove(scope: scope)
            updateSiteHistory()
        }

        var siteHistoryDebugActions: SiteHistoryDebugActions? {
            guard siteHistory != nil, let accountScopeID, let selectedSiteID else { return nil }
            return SiteHistoryDebugActions(
                scope: SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: selectedSiteID),
                reset: { [weak self] in await self?.resetSiteHistoryOnDevice() },
                replayReveal: { [weak self] in self?.solarProgress.replayReveal() },
                runHealthPass: { [weak self] in
                    guard let self else { return "Unavailable" }
                    let scope = SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: selectedSiteID)
                    return await runSolarHealthPassDebug(scope: scope)
                }
            )
        }

        private func runSolarHealthPassDebug(scope: SolarForecastSiteScope) async -> String {
            let started = ProcessInfo.processInfo.systemUptime
            do {
                guard let record = try await solarSetup.record(scope: scope) else {
                    return "No layout record"
                }
                guard let result = try await SolarHealthPass.run(
                    scope: scope, history: solarHistory, record: record) else {
                    return "Missing location, time zone, or layout"
                }
                let elapsed = String(format: "%.1fs", ProcessInfo.processInfo.systemUptime - started)
                let summary = result.years.map { year in
                    let factor = year.capacity.map { String(format: "%.2f", $0.site) } ?? "—"
                    return "\(year.year): \(factor) (\(year.clearDays)d, \(year.shade.count)s)"
                }.joined(separator: ", ")
                return "\(result.reference.source.rawValue) in \(elapsed): \(summary)"
            } catch {
                return "Failed: \(error.localizedDescription)"
            }
        }
    }

    /// The Debug section at the foot of Site History.
    struct SiteHistoryDebugSection: View {
        let actions: SiteHistoryDebugActions
        @State private var isConfirmingReset = false
        @State private var isResetting = false
        @State private var isRunningHealthPass = false
        @State private var healthPassSummary: String?

        var body: some View {
            Section {
                Button(isRunningHealthPass ? "Running Health Pass…" : "Run Health Pass") {
                    isRunningHealthPass = true
                    Task {
                        healthPassSummary = await actions.runHealthPass()
                        isRunningHealthPass = false
                    }
                }
                .disabled(isRunningHealthPass)
                if let healthPassSummary {
                    Text(healthPassSummary)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Button("Replay Reveal") { Task { await actions.replayReveal() } }
                Button("Reset History on This Device", role: .destructive) { isConfirmingReset = true }
                    .disabled(isResetting)
                    .confirmationDialog("Reset this site’s history on this device?",
                                        isPresented: $isConfirmingReset, titleVisibility: .visible) {
                        Button("Reset", role: .destructive) {
                            isResetting = true
                            Task {
                                await actions.reset()
                                isResetting = false
                            }
                        }
                        Button("Cancel", role: .cancel) {}
                    } message: {
                        Text("Starts finding the solar system again and forgets the history stored on this "
                            + "device. The server’s history and your solar layout stay.")
                    }
            } header: {
                Text("Debug")
            } footer: {
                Text("Debug builds only. Replay Reveal plays the reveal here, or owes it to the banner if you "
                    + "leave first.")
            }
        }
    }
#endif
