import PWUsageCore
import SwiftUI

/// Section in Solar System settings showing Past Year and Lifetime savings and a button into Rate Plans.
struct SolarSystemSavingsSection: View {
    let state: SavingsState
    let currency: String
    let hasRatePlans: Bool?
    let onOpenRatePlans: () -> Void
    var onCaveatAction: (SavingsCaveat.Action) -> Void = { _ in }
    /// The estimate setup step still needed; its rows stay here even when the Home accessory is dismissed.
    var estimatePrompt: RateEstimatesPrompt?
    var estimateUtilityName: String?
    var onChooseEstimateSetup: (RateEstimatesPrompt) -> Void = { _ in }
    /// The may-be-outdated note for a fixed plan that covers today on estimated rates.
    var fixedPlanNote: String?
    /// How much of the site's history the phone holds, which names the lifetime block.
    var historyCoverage: SavingsHistoryCoverage = .complete
    var timeZone: TimeZone = .current
    var computedAt: Date?
    var onHistoryAction: (SiteDeepHistoryPresentation.Action) -> Void = { _ in }

    var body: some View {
        Section("Savings") {
            if let estimatePrompt {
                RateEstimatesSetupRows(
                    prompt: estimatePrompt,
                    utilityName: estimateUtilityName,
                    onChoose: { onChooseEstimateSetup(estimatePrompt) }
                )
            }
            switch state {
            case .ready(let report):
                readyRows(year: report.year, lifetime: report.lifetime)
            case .server(let result):
                readyRows(year: result.year, lifetime: result.lifetime)
                if let computedAt { SolarAnalysisFreshnessLabel(computedAt: computedAt) }
            case .notReady(.serverPending):
                analysisStatus("Calculating Savings…")
            case .notReady(.serverUnavailable):
                analysisStatus("Savings are temporarily unavailable.")
            case .notReady(.repricing):
                analysisStatus("Savings are updating after a rate plan change.")
            case .notReady(.noReferencePlan):
                Text(SavingsPresentation.solarSetupPrompt)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                planActionButton
            case .notReady(.flowsMissing):
                Text("Savings will appear once energy history is available.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                planActionButton
            case .notReady(.noTimeline):
                Text("Add a rate plan to calculate savings.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func analysisStatus(_ text: LocalizedStringKey) -> some View {
        Text(text).font(.subheadline).foregroundStyle(.secondary)
    }

    @ViewBuilder
    private func readyRows(year: SavingsFigures, lifetime: SavingsFigures) -> some View {
        if year.daysWithData > 0 {
            periodBlock(
                title: String(localized: "solar.savings.pastYear", defaultValue: "Past Year"),
                figures: year, alwaysShowCoverage: false)
        }
        if SavingsPresentation.showsCard(lifetime) {
            periodBlock(
                title: historyCoverage.lifetimeTitle(timeZone: timeZone), figures: lifetime,
                alwaysShowCoverage: true, historyCoverage: historyCoverage
            )
        }
        if year.daysWithData == 0, !SavingsPresentation.showsCard(lifetime) {
            Text("No savings data for recorded days yet.")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
        if !SavingsPresentation.caveats(lifetime).contains(where: { $0.id == "fixed" }) {
            planActionButton
        }
    }

    private func periodBlock(
        title: String,
        figures: SavingsFigures,
        alwaysShowCoverage: Bool,
        historyCoverage: SavingsHistoryCoverage? = nil
    ) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            if figures.daysWithData > 0 {
                Text(SavingsPresentation.periodHeadline(figures, currency: currency))
                    .font(.subheadline.weight(.semibold))
                Text(SavingsPresentation.breakdownLine(figures, currency: currency))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Text(SavingsPresentation.fixedRateComparisonLine(figures, currency: currency))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                if let share = SavingsPresentation.estimatedShareLine(figures) {
                    Text(share)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
            }
            if alwaysShowCoverage || figures.daysWithData < figures.daysInPeriod {
                Text(SavingsPresentation.coverageLine(figures))
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
            }
            if let historyCoverage {
                SavingsHistoryCoverageRows(coverage: historyCoverage, notePath: \.note, onAction: onHistoryAction)
                    .padding(.top, 4)
            }
            if alwaysShowCoverage {
                SavingsCaveatRows(caveats: SavingsPresentation.caveats(figures), onAction: onCaveatAction)
            }
        }
        .padding(.vertical, 2)
    }

    private var planActionButton: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button(SavingsPresentation.ratePlansEntry(hasRatePlans: hasRatePlans).title, action: onOpenRatePlans)
            if let fixedPlanNote {
                Text(fixedPlanNote)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    static var readyPreview: some View {
        let year = SavingsFigures(
            costs: ScenarioCosts(recorded: 500, batteryFixed: 500, solarAlone: 1060, noSolar: 2180),
            daysWithData: 365,
            daysInPeriod: 365
        )
        let life = SavingsFigures(
            costs: ScenarioCosts(recorded: 2000, batteryFixed: 2000, solarAlone: 5240, noSolar: 11420),
            daysWithData: 2914,
            daysInPeriod: 2950
        )
        let section = SolarSystemSavingsSection(
            state: .notReady(.noTimeline),
            currency: "USD",
            hasRatePlans: true,
            onOpenRatePlans: {}
        )
        return List {
            Section("Savings") {
                section.readyRows(year: year, lifetime: life)
            }
        }
    }
}

#Preview("Ready") {
    SolarSystemSavingsSection.readyPreview
}
