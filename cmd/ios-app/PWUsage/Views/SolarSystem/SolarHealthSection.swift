import PWUsageCore
import SwiftUI

/// Combined Panel Health section: score, stats, compact findings row, ratio trend, and history analyzed.
struct SolarHealthSection: View {
    let report: SolarHealthReport
    let isLoading: Bool
    var onShowFindings: () -> Void = {}
    var onEditLayout: () -> Void = {}
    var deepHistory: SiteDeepHistoryModel?
    var healthResult: SolarHealthInspection?
    var snapshot: SolarAnalysisSnapshot?

    var body: some View {
        Section {
            scoreBlock
            potentialRow
            shadingRow
            dirtRow
            changeRow
            findingsRow
            if !report.changeOverTime.months.isEmpty || !report.dailyRatios.isEmpty {
                NavigationLink("Capacity & Ratio Trend") {
                    SolarHealthTrendView(report: report)
                }
            }
            historyAnalyzedRow
        } header: {
            sectionHeader
        }
    }

    private var sectionHeader: some View {
        HStack {
            Text("Panel Health")
            if isLoading {
                Spacer()
                ProgressView()
                    .controlSize(.small)
            }
        }
    }

    @ViewBuilder
    private var scoreBlock: some View {
        if let score = report.healthScore {
            healthScoreRows(score)
        } else if report.source == .manual {
            Text(SolarHealthScorePresentation.waitingForClearDays)
                .font(.subheadline)
                .foregroundStyle(.secondary)
        } else {
            manualPromptRow
        }
    }

    @ViewBuilder
    private func healthScoreRows(_ score: SolarHealthReport.HealthScore) -> some View {
        let presentation = SolarHealthScorePresentation(score: score)
        healthHeadlineRow(presentation)
        LabeledContent(presentation.efficiencyLabel, value: presentation.efficiencyValue)
        if let note = presentation.olderPanelsNote {
            captionNote(note)
        }
        if let note = presentation.restartNote {
            captionNote(note)
        }
        ForEach(presentation.directionRows, id: \.azimuth) { direction in
            LabeledContent(
                SolarSystemDetailsRows.direction(direction.azimuth),
                value: direction.value)
        }
        if let prompt = presentation.panelCheckPrompt {
            panelCheckRow(prompt)
        }
    }

    private func healthHeadlineRow(_ presentation: SolarHealthScorePresentation) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            LabeledContent("Health") {
                Text("\(presentation.headline) \(presentation.band)")
                    .fontWeight(.semibold)
                    .foregroundStyle(presentation.isEmphasized ? Color.emphasis : Color.primary)
            }
            if let detail = presentation.headlineDetail {
                captionNote(detail)
            }
        }
    }

    private func captionNote(_ text: String) -> some View {
        Text(text)
            .font(.caption)
            .foregroundStyle(.secondary)
    }

    private func panelCheckRow(_ prompt: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(prompt)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Button("Check Panel Details", action: onEditLayout)
                .font(.subheadline.weight(.medium))
        }
    }

    private var manualPromptRow: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Enter your panel count and wattage to see your absolute health score and expected "
                + "clear-day energy.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Button("Add Panel Details", action: onEditLayout)
                .font(.subheadline.weight(.medium))
        }
    }

    @ViewBuilder private var potentialRow: some View {
        if let pva = report.potentialVsActual {
            let value = String(
                localized: "solar.health.potentialValue",
                defaultValue: """
                \(pva.actualKwh, format: .number.precision(.fractionLength(1))) / \
                \(pva.expectedKwh, format: .number.precision(.fractionLength(1))) kWh
                """)
            VStack(alignment: .leading, spacing: 4) {
                LabeledContent("Potential vs actual", value: value)
                Text(SolarHealthScorePresentation.potentialCaption(pva))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        } else {
            LabeledContent("Potential vs actual", value: "Waiting for clear days")
        }
    }

    private var shadingRow: some View {
        let value: String
        if !report.shading.isShaded {
            value = String(localized: "solar.health.shadingNone", defaultValue: "None detected")
        } else {
            let seasons = Array(Set(report.shading.entries.map(\.season.localizedCapitalizedName))).sorted()
            let joined = seasons.joined(separator: ", ")
            value = report.shading.hasGrowth
                ? String(localized: "solar.health.shadingGrown", defaultValue: "\(joined) (grown)")
                : joined
        }
        return LabeledContent("Shading", value: value)
    }

    private var dirtRow: some View {
        let value: String
        if report.dirtLevel.isActive, let loss = report.dirtLevel.currentLossPercent {
            value = String(localized: "solar.health.dirtLoss",
                           defaultValue: "About \(loss, format: .number.precision(.fractionLength(1)))% loss")
        } else if let recovered = report.dirtLevel.lastRecoveredDay {
            value = String(localized: "solar.health.dirtRecovered",
                           defaultValue: "Clean · recovered \(recovered)")
        } else {
            value = String(localized: "solar.health.dirtClean", defaultValue: "Clean")
        }
        return LabeledContent("Dirt level", value: value)
    }

    private var changeRow: some View {
        let change = report.changeOverTime
        let value: String
        if change.hasEnoughHistoryForTrend {
            if let rate = change.agingPercentPerYear {
                let sign = rate >= 0 ? "+" : ""
                value = String(
                    localized: "solar.health.changeRate",
                    defaultValue: "\(sign)\(rate, format: .number.precision(.fractionLength(1)))% / yr")
            } else {
                value = String(localized: "solar.health.yearsLoaded",
                               defaultValue: """
                               \(change.years.count, format: .number.grouping(.never)) years loaded
                               """)
            }
        } else {
            value = String(localized: "solar.health.needsMoreHistory",
                           defaultValue: "Needs more history")
        }
        return LabeledContent("Change over time", value: value)
    }

    @ViewBuilder
    private var findingsRow: some View {
        let findings = report.visibleFindings
        if findings.isEmpty {
            HStack(spacing: 6) {
                Text("Findings")
                Spacer(minLength: 8)
                Image(systemName: "checkmark.circle")
                    .foregroundStyle(.secondary)
                Text("No issues found")
                    .foregroundStyle(.secondary)
            }
        } else {
            Button(action: onShowFindings) {
                findingsSummaryLabel(findings: findings)
            }
            .foregroundStyle(.primary)
        }
    }

    private func findingsSummaryLabel(findings: [SolarHealthFinding]) -> some View {
        let categories = SolarHealthFindingCategory.unique(in: findings)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text("Findings")
                    .lineLimit(1)
                Spacer(minLength: 8)
                Text("\(findings.count)")
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(Color.onEmphasis)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(Color.emphasis, in: Capsule())
                    .fixedSize()
                Image(systemName: "chevron.right")
                    .flipsForRightToLeftLayoutDirection(true)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            HStack(spacing: 6) {
                ForEach(categories, id: \.self) { category in
                    Text(category.label)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(Color.emphasis)
                        .lineLimit(1)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Color.emphasis.opacity(0.14), in: Capsule())
                        .fixedSize()
                }
            }
        }
        .padding(.vertical, 2)
    }

    private var historyAnalyzedRow: some View {
        SolarHistoryAnalyzedRow(
            report: report,
            healthResult: healthResult,
            deepHistory: deepHistory,
            snapshot: snapshot)
    }
}

/// Compact summary of what went into the health analysis (history span, clear days, weather),
/// with inline deep-history controls only while more history can be or is being loaded.
private struct SolarHistoryAnalyzedRow: View {
    let report: SolarHealthReport
    let healthResult: SolarHealthInspection?
    let deepHistory: SiteDeepHistoryModel?
    let snapshot: SolarAnalysisSnapshot?

    var body: some View {
        let parts = detailParts
        let detailText = parts.joined(separator: " · ")
        return VStack(alignment: .leading, spacing: 6) {
            LabeledContent("History analyzed", value: headlineValue)
            if !parts.isEmpty {
                Text(detailText)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let snapshot { SolarAnalysisFreshnessLabel(computedAt: snapshot.computedAt) }
            if let deepHistory { OlderHistoryControls(model: deepHistory) }
        }
    }

    private var headlineValue: String {
        let resultDays = healthResult?.years.reduce(0) { $0 + $1.clearDays }
        let clearCount = resultDays ?? report.dailyRatios.count
        return String(localized: "solar.health.clearDaysCount",
                      defaultValue: "\(clearCount, format: .number.grouping(.never)) clear days")
    }

    private var detailParts: [String] {
        var parts: [String] = []
        if let from = snapshot?.historyFrom, let through = snapshot?.historyThrough {
            parts.append(String(
                localized: "solar.health.historyRange",
                defaultValue: """
                \(SiteDeepHistoryPresentation.format(from)) – \
                \(SiteDeepHistoryPresentation.format(through))
                """))
        } else if let back = deepHistory?.status.loadedBack {
            parts.append(String(localized: "solar.deepHistory.backTo",
                                defaultValue: "Back to \(SiteDeepHistoryPresentation.format(back))"))
        } else if !report.changeOverTime.years.isEmpty {
            let count = report.changeOverTime.years.count
            parts.append(String(localized: "solar.health.yearsCount",
                                defaultValue: "\(count, format: .number.grouping(.never)) years"))
        }
        if snapshot == nil, let days = deepHistory?.status.daysLoaded, days > 0 {
            parts.append(String(localized: "solar.health.daysLoaded",
                                defaultValue: "\(days, format: .number.grouping(.never)) days loaded"))
        }
        if let precipDays = healthResult?.precipitationDays, precipDays > 0 {
            parts.append(String(localized: "solar.health.precipitationDays",
                                defaultValue: """
                                \(precipDays, format: .number.grouping(.never)) rain/snow days
                                """))
        }
        if let through = snapshot?.weatherThrough {
            parts.append(String(localized: "solar.health.weatherThrough",
                                defaultValue: "Weather through \(SiteDeepHistoryPresentation.format(through))"))
        }
        if snapshot?.weatherComplete == false {
            parts.append(String(localized: "solar.health.weatherIncomplete",
                                defaultValue: "Weather history is incomplete"))
        }
        return parts
    }
}

struct OlderHistoryControls: View {
    let model: SiteDeepHistoryModel
    @Environment(\.reconnectTesla) private var reconnectTesla

    var body: some View {
        let presentation = SiteDeepHistoryPresentation(status: model.status)
        if shouldShowHistoryStatus(model.status, presentation: presentation) {
            deepHistoryActionView(model: model, presentation: presentation)
        }
    }

    private func shouldShowHistoryStatus(
        _ status: SiteDeepHistoryModel.Status,
        presentation: SiteDeepHistoryPresentation
    ) -> Bool {
        if presentation.action != nil || status.isLoading { return true }
        switch status.phase {
        case .paused(.signIn), .unavailable:
            return true
        case .finished:
            return status.loadedBack == nil
        case .idle, .running, .waiting, .paused(.reconnectTesla):
            return false
        }
    }

    @ViewBuilder
    private func deepHistoryActionView(
        model: SiteDeepHistoryModel,
        presentation: SiteDeepHistoryPresentation
    ) -> some View {
        if model.status.isLoading {
            HStack(spacing: 8) {
                ProgressView()
                    .controlSize(.small)
                Text(presentation.statusLine)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        } else if shouldShowNonLoadingStatus(model.status) {
            Text(presentation.statusLine)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        if let action = presentation.action {
            actionButton(action, model: model)
                .font(.subheadline.weight(.medium))
        }
    }

    private func shouldShowNonLoadingStatus(_ status: SiteDeepHistoryModel.Status) -> Bool {
        switch status.phase {
        case .paused, .unavailable:
            true
        case .finished:
            status.loadedBack == nil
        case .idle, .running, .waiting:
            false
        }
    }

    @ViewBuilder
    private func actionButton(_ action: SiteDeepHistoryPresentation.Action, model: SiteDeepHistoryModel) -> some View {
        switch action {
        case .load:
            Button("Load More History") { model.start() }
        case .continueLoading:
            Button("Continue Loading") { model.start() }
        case .stop:
            Button("Stop") { Task { await model.stop() } }
        case .reconnectTesla:
            if let reconnectTesla {
                Button("Reconnect Tesla") { Task { await reconnectTesla.perform() } }
            }
        }
    }
}
