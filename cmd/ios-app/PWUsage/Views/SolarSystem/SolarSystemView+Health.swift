import SwiftUI

extension SolarSystemView {
    @ViewBuilder
    func panelHealthSection(onShowFindings: @escaping () -> Void, onEditLayout: @escaping () -> Void) -> some View {
        if let report = healthReport {
            SolarHealthSection(
                report: report,
                isLoading: solarHealth?.isRunning ?? false,
                onShowFindings: onShowFindings,
                onEditLayout: onEditLayout,
                deepHistory: deepHistory,
                healthResult: healthInspection,
                snapshot: analysisSnapshot)
        } else if coordinator.usesServerSolarAnalysis {
            Section("Panel Health") {
                Text(panelHealthStatus).foregroundStyle(.secondary)
                if let snapshot = analysisSnapshot, snapshot.solarHealthUnavailable != nil {
                    SolarAnalysisFreshnessLabel(computedAt: snapshot.computedAt)
                }
                if let deepHistory { OlderHistoryControls(model: deepHistory) }
            }
        } else if solarHealth?.isRunning == true {
            Section("Panel Health") {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Checking panel health…")
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    private var panelHealthStatus: String {
        switch analysisSnapshot?.solarHealthUnavailable {
        case .noLayout:
            return String(localized: "solar.system.panelHealthStatus.noLayout",
                          defaultValue: "Add a panel layout to see panel health.")
        case .noLocation:
            return String(localized: "solar.system.panelHealthStatus.noLocation",
                          defaultValue: "Add your home location to see panel health.")
        case .noHistory:
            return String(localized: "solar.system.panelHealthStatus.noHistory",
                          defaultValue: "Panel Health will appear once solar history is available.")
        case nil:
            return coordinator.solarAnalysis == .failed
                ? String(localized: "solar.system.panelHealthStatus.unavailable",
                         defaultValue: "Panel Health is temporarily unavailable.")
                : String(localized: "solar.system.panelHealthStatus.checking",
                         defaultValue: "Checking panel health…")
        }
    }
}
