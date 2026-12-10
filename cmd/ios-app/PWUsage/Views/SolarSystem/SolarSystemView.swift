import PWUsageCore
import SwiftUI

/// Solar System in Settings: finding the site's solar system as a picture, which then becomes the
/// System card with what was found, and the home location it was found from. Merges the former
/// Site History and Solar Forecast.
struct SolarSystemView: View {
    @ObservedObject var coordinator: DashboardCoordinator
    /// Nil when the site has no history available; the screen then shows only what is stored.
    let site: MobileSite
    let status: SiteHistoryStatus?
    var debugActions: SiteHistoryDebugActions?
    /// Opened from the banner's location prompt: go straight to the location step.
    var startsAtLocation = false
    /// After a new home location is saved, so a search that stopped for want of one resumes.
    var onLocationSaved: () -> Void = {}
    /// The reveal owed for a system found while nobody was watching has been seen.
    var onRevealSeen: () -> Void = {}
    /// The screen appeared (`true`) or went away (`false`), so onboarding progress is watched.
    var onWatchingChanged: (Bool) -> Void = { _ in }
    /// Loads history older than the layout search reads, on request; nil hides the row.
    var deepHistory: SiteDeepHistoryModel?
    /// On-device health classification for demo fixtures.
    var solarHealth: SolarHealthModel?

    private static let visualID = "solar-system-visual"

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.reconnectTesla) private var reconnectTesla
    @State private var isConfirmingLocation = false
    @State private var outcome: SolarLocationShareResult?
    @State private var didStartAtLocation = false
    @State private var record: SolarLayoutRecord?
    @State private var isEditingLayout = false
    @State private var isShowingFindings = false
    @State private var savingsSheet: SolarSavingsSheet?

    private var stored: (location: SolarHomeLocation?, layout: SolarLayout?)? {
        guard case .enabled(let location, let layout, _)? = coordinator.solarLayoutStatus else { return nil }
        return (location, layout)
    }

    var body: some View {
        // Waiting text names a time, so re-read the clock now and then.
        TimelineView(.periodic(from: .now, by: 60)) { context in
            content(SiteHistoryPresentation(status: status, now: context.date))
        }
        .navigationTitle("Solar System")
        .inlineNavigationTitle()
        .onAppear { onWatchingChanged(true) }
        .onDisappear { onWatchingChanged(false) }
        .sheet(isPresented: $isConfirmingLocation) {
            HomeLocationSheet(coordinator: coordinator) { result in
                outcome = result
                onLocationSaved()
            }
        }
        .sheet(isPresented: $isEditingLayout) {
            ManualLayoutEditor(initial: record?.manualLayout, detected: record?.result) { layout in
                guard await coordinator.saveManualLayout(layout) else { return false }
                record = await coordinator.manualLayoutRecord()
                solarHealth?.reload()
                await coordinator.refreshSolarAnalysis()
                return true
            }
        }
        .sheet(isPresented: $isShowingFindings) {
            if let report = healthReport {
                SolarHealthFindingsSheet(
                    report: report,
                    context: inspectionContext(layout: activeLayout))
            }
        }
        .onAppear {
            solarHealth?.markFindingsSeen()
            coordinator.markSolarAnalysisFindingsSeen()
            guard startsAtLocation, !didStartAtLocation else { return }
            didStartAtLocation = true
            isConfirmingLocation = true
        }
        .task { await solarHealth?.reloadIfNeeded() }
        .task(id: "\(site.id)-\(scenePhase)") {
            if scenePhase == .active { await coordinator.keepSolarAnalysisCurrent() }
        }
        .onChange(of: healthReport) { coordinator.markSolarAnalysisFindingsSeen() }
        .onChange(of: solarHealth?.hasUnreadFinding) { solarHealth?.markFindingsSeen() }
        .onDisappear { coordinator.solarSurfaceDisappeared(.settings) }
        .task(id: site.id) {
            record = await coordinator.manualLayoutRecord()
            await coordinator.solarSettingsAppeared()
            guard !Task.isCancelled else { return }
            record = await coordinator.manualLayoutRecord()
            await coordinator.loadTimingDetailAppeared(surface: nil)
        }
        .task(id: site.id) { await coordinator.refreshSavings() }
        .sheet(item: $savingsSheet) { sheet in
            switch sheet {
            case .systemCosts:
                SystemCostsForm(
                    costs: coordinator.savingsTimeline?.systemCosts,
                    batteryStartDay: batteryStartDay,
                    hasPowerwall: hasPowerwall,
                    timeZone: siteTimeZone,
                    currency: currency,
                    onSave: { request in await coordinator.saveSystemCosts(request) }
                )
            case let .ratePlans(startsAdding, scrollTarget):
                RatePlansSheet(
                    site: site, actions: .live(coordinator), startsAddingPlan: startsAdding, scrollTarget: scrollTarget
                )
            case .rateEstimates(let prompt):
                RateEstimatesSetupSheet(
                    prompt: prompt,
                    utilityName: coordinator.savingsTimeline?.estimates?.utilityName,
                    actions: .live(coordinator)
                )
            }
        }
    }

    /// The savings timeline's zone first, so the payback section matches the savings math; then the bill's zone.
    private var siteTimeZone: TimeZone {
        let identifier = coordinator.savingsTimeline?.timezone ?? coordinator.bill.response?.site.timezone ?? ""
        return TimeZone(identifier: identifier) ?? .current
    }

    private var currency: String {
        analysisSnapshot?.currency ?? coordinator.savingsTimeline?.currency
            ?? coordinator.bill.response?.currentBill.currency ?? "USD"
    }

    /// The Powerwall's first day of battery flow, from the savings report.
    private var batteryStartDay: String? {
        if coordinator.usesServerSolarAnalysis { return analysisSnapshot?.savings?.batteryStartDay }
        guard case .ready(let report) = coordinator.savings else { return nil }
        return report.batteryStartDay
    }

    private var hasPowerwall: Bool {
        coordinator.savingsTimeline?.battery != nil
            || batteryStartDay != nil
            || coordinator.savingsTimeline?.systemCosts?.powerwall != nil
    }

    private var activeLayout: SolarLayout? {
        status != nil ? status?.layout : stored?.layout
    }

    private func content(_ presentation: SiteHistoryPresentation) -> some View {
        // The status's own layout honors the Debug "Ignore Existing Layout" setting.
        let layout = activeLayout
        return ScrollViewReader { proxy in
            list(presentation, layout: layout)
                // The screen keeps its place between visits, and an owed reveal plays only once.
                .onAppear { scrollToRevealIfOwed(proxy) }
                .onChange(of: status?.isRevealOwed) { withAnimation { scrollToRevealIfOwed(proxy) } }
        }
    }

    private func scrollToRevealIfOwed(_ proxy: ScrollViewProxy) {
        guard status?.isRevealOwed == true else { return }
        proxy.scrollTo(Self.visualID, anchor: .top)
    }

    private func list(_ presentation: SiteHistoryPresentation, layout: SolarLayout?) -> some View {
        let overlay = houseHealthOverlay
        return List {
            if status != nil || layout != nil {
                Section {
                    SolarSystemVisual(
                        input: SolarSystemSceneInput(
                            status: status, layout: layout, isWaiting: presentation.phase == .waiting,
                            manualLayout: record?.manualLayout, healthOverlay: overlay, now: .now),
                        summary: status == nil && layout != nil
                            ? layout.map { SiteHistoryPresentation.describe($0) } ?? ""
                            : presentation.accessibilitySummary,
                        onRevealSeen: onRevealSeen)
                        .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 12, trailing: 0))
                        .id(Self.visualID)
                    if status != nil, !presentation.statusLine.isEmpty { statusRow(presentation) }
                    if let layout {
                        SolarSystemDetailsRows(
                            layout: layout, manual: record?.manualLayout,
                            isImproving: presentation.phase == .foundImproving)
                    }
                } header: {
                    systemHeader(hasLayout: layout != nil)
                }
            } else if coordinator.solarLayoutStatus == nil {
                Section { Text("Checking solar forecast availability…") }
            } else if stored == nil {
                Section { Text("Solar forecasting isn’t available for this site yet.") }
            }
            savingsSection
            paybackSection
            panelHealthSection(
                onShowFindings: { isShowingFindings = true },
                onEditLayout: { isEditingLayout = true }
            )
            if stored != nil || status != nil { locationSection }
            #if DEBUG
                if let debugActions { SiteHistoryDebugSection(actions: debugActions) }
            #endif
        }
    }

    /// Nil until the rate plan timeline loads.
    private var hasRatePlans: Bool? { coordinator.savingsTimeline.map { !$0.periods.isEmpty } }

    private var savingsSection: some View {
        SolarSystemSavingsSection(
            state: coordinator.presentedSavings(),
            currency: currency,
            hasRatePlans: hasRatePlans,
            onOpenRatePlans: {
                let entry = SavingsPresentation.ratePlansEntry(hasRatePlans: hasRatePlans)
                savingsSheet = .ratePlans(startsAdding: entry.startsAdding, scrollTo: entry.startsAdding ? nil : .today)
            },
            onCaveatAction: routeCaveat,
            estimatePrompt: RateEstimatesPresentation.prompt(coordinator.savingsTimeline?.estimates),
            estimateUtilityName: coordinator.savingsTimeline?.estimates?.utilityName,
            onChooseEstimateSetup: { savingsSheet = .rateEstimates($0) },
            fixedPlanNote: RateEstimatesPresentation.fixedPlanMayBeOutdatedNote(
                coordinator.savingsTimeline?.estimates,
                referencePeriods: coordinator.savingsTimeline?.referencePeriods ?? [],
                periods: coordinator.savingsTimeline?.periods ?? []
            ),
            historyCoverage: historyCoverage,
            timeZone: siteTimeZone,
            computedAt: analysisSnapshot?.computedAt,
            onHistoryAction: runHistoryAction
        )
    }

    private var historyCoverage: SavingsHistoryCoverage {
        if let snapshot = analysisSnapshot { return SavingsHistoryCoverage(snapshot: snapshot) }
        guard case .ready(let report) = coordinator.savings else { return .complete }
        return SavingsHistoryCoverage(firstStoredDay: report.firstStoredDay, olderHistory: deepHistory?.status)
    }

    private func runHistoryAction(_ action: SiteDeepHistoryPresentation.Action) {
        switch action {
        case .load, .continueLoading: deepHistory?.start()
        case .stop: Task { await deepHistory?.stop() }
        case .reconnectTesla: Task { await reconnectTesla?.perform() }
        }
    }

    private func routeCaveat(_ action: SavingsCaveat.Action) {
        switch action {
        case let .openRatePlans(ranges):
            savingsSheet = .ratePlans(startsAdding: false, scrollTo: .firstUncovered(within: ranges))
        case .fixRatePlans: savingsSheet = .ratePlans(startsAdding: false, scrollTo: nil)
        }
    }

    private var paybackSection: some View {
        SolarSystemPaybackSection(
            state: coordinator.presentedSavings(),
            costs: coordinator.savingsTimeline?.systemCosts,
            change: solarHealth?.report?.changeOverTime,
            currency: currency,
            timeZone: siteTimeZone,
            onEditCosts: { savingsSheet = .systemCosts },
            onCaveatAction: routeCaveat,
            historyCoverage: historyCoverage,
            computedAt: analysisSnapshot?.computedAt,
            onHistoryAction: runHistoryAction
        )
    }

    var analysisSnapshot: SolarAnalysisSnapshot? { coordinator.solarAnalysis.snapshot }

    var healthReport: SolarHealthReport? {
        analysisSnapshot?.solarHealth?.report ?? solarHealth?.report
    }

    var healthInspection: SolarHealthInspection? {
        analysisSnapshot?.solarHealth?.inspection ?? solarHealth?.result.map { SolarHealthInspection($0) }
    }

    /// The card's title, with Edit at the top right once a system is found, as Smart Shift's cards do.
    private func systemHeader(hasLayout: Bool) -> some View {
        HStack {
            let title = hasLayout
                ? String(localized: "solar.system.header.system", defaultValue: "System")
                : String(localized: "solar.system.header.findYourSystem", defaultValue: "Find Your Solar System")
            Text(title)
            Spacer()
            if hasLayout {
                Button("Edit") { isEditingLayout = true }
                    .textCase(nil)
                    .font(.subheadline.weight(.medium))
            }
        }
    }

    private func statusRow(_ presentation: SiteHistoryPresentation) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(presentation.statusLine)
                .font(.subheadline)
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            if let action = presentation.action { actionButton(action) }
        }
    }

    @ViewBuilder private func actionButton(_ action: SiteHistoryPresentation.Action) -> some View {
        switch action {
        case .reconnectTesla:
            if let reconnectTesla {
                Button("Reconnect Tesla") { Task { await reconnectTesla.perform() } }
                    .emphasisProminentButton()
            }
        case .addLocation:
            Button("Add Location") { isConfirmingLocation = true }
                .emphasisProminentButton()
        case .useExactLocation:
            Button("Use My Exact Home Location") { isConfirmingLocation = true }
        }
    }

    // MARK: - Home location

    private var location: SolarHomeLocation? { stored?.location }

    private func inspectionContext(layout: SolarLayout?) -> SolarHouseInspectionContext {
        SolarHouseInspectionContext(
            layout: layout,
            manualLayout: record?.manualLayout,
            result: healthInspection,
            latitude: location?.latitude ?? status?.latitude ?? 40.0,
            longitude: location?.longitude ?? 0.0)
    }

    private var houseHealthOverlay: SolarHouseHealthOverlay? {
        guard healthReport != nil || healthInspection != nil else { return nil }
        let latitude = location?.latitude ?? status?.latitude ?? 40.0
        return SolarHouseHealthOverlay(
            report: healthReport,
            result: healthInspection,
            state: SolarHouseHealthState(latitude: latitude),
            latitude: latitude,
            longitude: location?.longitude ?? 0.0)
    }

    private var locationSection: some View {
        Section {
            LabeledContent("Home location", value: locationValue)
            if let outcome { SolarLocationOutcomeView(outcome: outcome) }
            Button(locationButtonTitle) { isConfirmingLocation = true }
        } header: {
            Text("Home Location")
        } footer: {
            Text(String(localized: "solar.system.location.usedForFacing", defaultValue: """
            Used to work out which way your panels face. Rounded to about 1 km and \
            saved with your home, so everyone with access to it sees the same location.
            """))
        }
    }

    /// The coordinator's record when it has one, else the status's (read from the same record).
    private var locationState: SiteHistoryStatus.LocationState {
        if let source = location?.source { return source.isExact ? .exact : .estimated }
        return status?.location ?? .none
    }

    private var locationValue: String {
        switch locationState {
        case .none: String(localized: "solar.system.location.notSet", defaultValue: "Not set")
        case .estimated: String(localized: "solar.system.location.estimated", defaultValue: "Estimated")
        case .exact: String(localized: "solar.system.location.exact", defaultValue: "Exact")
        }
    }

    /// A location action is always available, so a declined or failed attempt can be retried.
    private var locationButtonTitle: String {
        switch locationState {
        case .none: String(localized: "solar.system.location.add", defaultValue: "Add Location")
        case .estimated: String(localized: "solar.system.location.useExact", defaultValue: "Use My Exact Home Location")
        case .exact: String(localized: "solar.system.location.updateHome", defaultValue: "Update Home Location")
        }
    }
}

private enum SolarSavingsSheet: Identifiable {
    case ratePlans(startsAdding: Bool, scrollTo: RatePlansScrollTarget?)
    case rateEstimates(RateEstimatesPrompt)
    case systemCosts

    var id: String {
        switch self {
        case .ratePlans: "ratePlans"
        case .systemCosts: "systemCosts"
        case .rateEstimates(let prompt): "rateEstimates-\(prompt)"
        }
    }
}
