import PWUsageCore
import SwiftUI

/// The on-device estimate's own arithmetic, captured with the sheet.
struct SmartShiftEstimateDetails {
    let comparison: LoadTimingForecastEstimator.Comparison?
    let rows: [PeriodRow]
    let breakdowns: [CostBreakdown]
    /// Why a cheaper start isn't suggested, when the safety rule turned one down.
    var ruledOutNote: String?
    /// Present only when the solar forecast priced this comparison.
    let forecastFetchedAt: Date?
    let contextAsOf: Date?
}

/// What the sheet says about where its numbers come from, for both kinds of content.
struct SmartShiftDetailsFooter: Equatable {
    struct Attribution: Equatable {
        let text: String
        let url: URL?
    }

    /// How old the energy data is, shown as words that tick with the clock.
    struct Freshness: Equatable {
        let isUnavailable: Bool
        let energyDataThrough: Date?
    }

    var billingCycle: String?
    var energyThrough: String?
    var freshness: Freshness?
    var calculated: String?
    var lastCalendarSync: String?
    var forecastNotes: [SmartShiftVerdict.Note] = []
    var attribution: Attribution?

    /// "Calendar last synced Dec 10, 2026 at 2:03 PM", in the site's time zone; nil when it never synced.
    static func calendarSyncLine(_ iso: String?, timeZoneID: String, locale: Locale = .current) -> String? {
        guard let iso, let date = EvCalendarDateFormatting.parseISO(iso) else { return nil }
        var style = Date.FormatStyle(date: .abbreviated, time: .shortened, locale: locale)
        style.timeZone = TimeZone(identifier: timeZoneID) ?? .gmt
        return "Calendar last synced \(style.format(date))"
    }
}

/// What "How this is worked out" shows, captured when it is opened so later
/// refreshes don't change the sheet under the reader.
struct SmartShiftDetailsSnapshot: Identifiable {
    enum Content {
        /// The on-device estimate: the choice tiles and bank chart come from the verdict.
        case estimate(SmartShiftVerdict, SmartShiftEstimateDetails)
        /// A server charging plan, which has no bank chart.
        case plan(EvPlanDetails)
        /// No verdict to explain (a blocked estimate): only where the data comes from.
        case dataOnly
    }

    let id = UUID()
    /// The job it explains, so a start time picked here is filed under that job.
    let jobID: String
    let content: Content
    let footer: SmartShiftDetailsFooter
    let capturedAt: Date
    /// The pass's inputs and result, for "Copy diagnostics"; `nil` without a Job.
    var diagnostics: SmartShiftDiagnostics?
    /// The start time the person already picked, so the tiles and chart open on it.
    var initialChoice: SmartShiftChoiceID?
}

/// One forecast note, with the way into the solar settings where the note offers one.
struct SmartShiftForecastNoteView: View {
    let note: SmartShiftVerdict.Note
    var onOpenSolarSettings: () -> Void = {}

    var body: some View {
        switch note {
        case .noForecast(let usesHistory):
            noteText(usesHistory ? SmartShiftPresentation.noForecastHistoryNote : SmartShiftPresentation.noForecastNote)
        case .automaticForecast(let message):
            VStack(alignment: .leading, spacing: 6) {
                noteText(message)
                Button("Solar Forecast Settings", systemImage: "sun.max", action: onOpenSolarSettings)
                    .font(.footnote.weight(.semibold))
                    .buttonStyle(.borderless)
            }
        case .forecastState(let message):
            noteText(message)
        case .unobservedBalance:
            noteText(SmartShiftPresentation.unobservedBalanceNote)
        }
    }

    private func noteText(_ text: String) -> some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: SectionTheme.maxProseWidth, alignment: .leading)
    }
}

/// The numbers the page leaves out. An estimate starts with its choice tiles and bank chart, a plan with
/// each charge's numbers; both end with where the data comes from.
struct SmartShiftDetailsView: View {
    let snapshot: SmartShiftDetailsSnapshot
    /// Reads the forecast store's state when diagnostics are copied.
    var solarForecast: () async -> SmartShiftDiagnostics.SolarForecast? = { nil }
    /// Told when the person picks another start time in the sheet.
    var onChoiceChange: ((SmartShiftChoiceID) -> Void)?
    var onOpenSolarSettings: () -> Void = {}

    @Environment(\.dismiss) private var dismiss
    @State private var copiedDiagnostics = false

    var body: some View {
        NavigationStack {
            List {
                switch snapshot.content {
                case .estimate(let verdict, let estimate):
                    estimateSections(verdict, estimate)
                case .plan(let details):
                    planSections(details)
                case .dataOnly:
                    EmptyView()
                }
                footerSections
                diagnosticsSection
            }
            .navigationTitle("How This Is Worked Out")
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    @ViewBuilder
    private func estimateSections(_ verdict: SmartShiftVerdict, _ estimate: SmartShiftEstimateDetails) -> some View {
        Section {
            SmartShiftBankSection(
                verdict: verdict, initialChoice: snapshot.initialChoice, onChoiceChange: onChoiceChange)
                .listRowInsets(EdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 16))
        }
        Section { Text(verdict.why) }
        breakdownSections(estimate)
        contextSections(estimate)
    }

    @ViewBuilder
    private func breakdownSections(_ estimate: SmartShiftEstimateDetails) -> some View {
        ForEach(Array(estimate.breakdowns.enumerated()), id: \.offset) { _, breakdown in
            breakdownSection(breakdown)
        }
        if !estimate.breakdowns.isEmpty {
            Section {
                if let solar = estimate.comparison?.estimatedSolarContribution, solar > 0 {
                    let solarKwh = solar.formatted(.number.precision(.fractionLength(1)))
                    Text("About \(solarKwh) kWh of this run could come from your solar.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            } footer: {
                Text("Energy from a bank costs only the export credit you give up. "
                    + "The rest is bought at the period's rate.")
            }
        }
        if let ruledOut = estimate.ruledOutNote {
            Section {
                Text(ruledOut)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder
    private func breakdownSection(_ breakdown: CostBreakdown) -> some View {
        Section {
            ForEach(Array(breakdown.lines.enumerated()), id: \.offset) { _, line in
                HStack(alignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(line.period).font(.body.weight(.semibold))
                        Text(line.detail)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Text(line.amount)
                        .monospacedDigit()
                }
                .accessibilityElement(children: .combine)
            }
            HStack {
                Text("Added to your bill").font(.body.weight(.semibold))
                Spacer()
                Text(breakdown.total)
                    .font(.body.weight(.bold))
                    .monospacedDigit()
            }
            .accessibilityElement(children: .combine)
            ForEach(breakdown.notes, id: \.self) { note in
                Text(note)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        } header: {
            Text(breakdown.title)
        }
    }

    /// Rate periods, freshness and assumptions.
    @ViewBuilder
    private func contextSections(_ estimate: SmartShiftEstimateDetails) -> some View {
        Section("Rate periods") {
            ForEach(Array(estimate.rows.enumerated()), id: \.offset) { _, row in
                HStack(alignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(row.name).font(.body.weight(.semibold))
                        Text("Buy \(row.buy) · Sell \(row.sell)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Text(row.balance)
                        .font(.subheadline)
                        .monospacedDigit()
                        .foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
            }
        }
        if estimate.forecastFetchedAt != nil || estimate.contextAsOf != nil {
            Section("Freshness") {
                let forecastFreshness = DashboardPresentation.freshness(
                    estimate.forecastFetchedAt, now: snapshot.capturedAt, staleAfter: 6 * 60 * 60)
                Text("Solar forecast · \(forecastFreshness)")
                let patternFreshness = DashboardPresentation.freshness(
                    estimate.contextAsOf, now: snapshot.capturedAt, staleAfter: 24 * 60 * 60)
                Text("Household pattern · \(patternFreshness)")
            }
            .font(.subheadline)
        }
        if let assumptions = estimate.comparison?.assumptions, !assumptions.isEmpty {
            Section("Assumptions") {
                ForEach(assumptions, id: \.self) { assumption in
                    Text(assumption)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }

    /// The billing cycle, how fresh the data is, the forecast notes and where the forecast comes from.
    @ViewBuilder private var footerSections: some View {
        let footer = snapshot.footer
        let facts = [footer.billingCycle, footer.energyThrough, footer.calculated, footer.lastCalendarSync]
            .compactMap(\.self)
        if !facts.isEmpty || footer.freshness != nil {
            Section("Data") {
                ForEach(facts, id: \.self) { fact in
                    Text(fact).font(.subheadline).foregroundStyle(.secondary)
                }
                if let freshness = footer.freshness {
                    LoadTimingFreshnessLabel(
                        isUnavailable: freshness.isUnavailable, energyDataThrough: freshness.energyDataThrough,
                        announcesFreshness: false)
                }
            }
        }
        if !footer.forecastNotes.isEmpty || footer.attribution != nil {
            Section("Solar forecast") {
                ForEach(Array(footer.forecastNotes.enumerated()), id: \.offset) { _, note in
                    SmartShiftForecastNoteView(note: note, onOpenSolarSettings: onOpenSolarSettings)
                }
                if let attribution = footer.attribution {
                    SolarForecastAttributionView(attribution: attribution.text, url: attribution.url)
                        .font(.footnote)
                }
            }
        }
    }

    @ViewBuilder private var diagnosticsSection: some View {
        if let diagnostics = snapshot.diagnostics {
            Section {
                Button {
                    Task {
                        var diagnostics = diagnostics
                        diagnostics.solarForecast = await solarForecast()
                        guard let json = try? diagnostics.json() else { return }
                        Clipboard.copy(json)
                        copiedDiagnostics = true
                    }
                } label: {
                    Label(copiedDiagnostics ? "Copied" : "Copy diagnostics",
                          systemImage: copiedDiagnostics ? "checkmark" : "doc.on.doc")
                }
            } footer: {
                Text("Copies this comparison's inputs and result as JSON, for troubleshooting. "
                    + "It includes your site ID but no keys or passwords.")
            }
        }
    }
}
