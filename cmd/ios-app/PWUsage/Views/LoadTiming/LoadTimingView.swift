import PWUsageCore
import SwiftUI

struct LoadTimingView: View {
    @ObservedObject var coordinator: DashboardCoordinator
    let site: MobileSite
    let isSelected: Bool

    /// On iOS 26.1 and later the tab bar's accessory carries a running session, so the toolbar button
    /// steps aside. It stays to start one, and everywhere the accessory is unavailable.
    private var showsHoldAccessory: Bool {
        if #available(iOS 26.1, *) {
            BatteryHoldAccessoryModel(state: coordinator.batteryHold, now: .now) != nil
        } else {
            false
        }
    }

    @StateObject var profileStore: LoadProfileStore
    @State var isProfileSheetPresented = false
    @State var isCarSheetPresented = false
    @State var isJobPickerPresented = false
    @State var isSolarForecastSheetPresented = false
    @State var isCalendarSettingsPresented = false
    @State var isTripsSheetPresented = false
    @State var editingCarDraft: ProfileDraft?
    @State var carEditorError: String?
    /// True while Retry's fetch runs, so the button can't start a second one.
    @State var isRetrying = false
    @State var detailsSnapshot: SmartShiftDetailsSnapshot?
    /// Bumped when the comparison goes stale on its own (see `nextRefresh`), to run a body pass.
    @State var staleRefreshes = 0
    /// False once the verdict headline scrolls away, which moves it into the bar under the title.
    @State var heroIsVisible = true
    @State var heroTracking = ScrollHero.Tracking()
    /// The verdict headline on screen, kept for the bar, which sits outside the once-per-pass evaluation.
    @State var barRecommendation: String?
    nonisolated static let scrollContentSpace = "smartShiftScrollContent"

    /// `profileStore` is an autoclosure so a caller that builds one on every
    /// body pass only has it built once, like the `StateObject` it feeds.
    init(
        coordinator: DashboardCoordinator, site: MobileSite, isSelected: Bool = true,
        profileStore: @autoclosure @escaping () -> LoadProfileStore
    ) {
        self.coordinator = coordinator
        self.site = site
        self.isSelected = isSelected
        _profileStore = StateObject(wrappedValue: profileStore())
    }

    var response: MobileBillResponse? { coordinator.bill.response }
    var timing: LoadTiming? { response?.loadTiming }
    var currencyCode: String { response?.currentBill.currency ?? "USD" }
    var timeZone: String { response?.site.timezone ?? "UTC" }

    /// The Job on screen: this phone's pick, else the first. It reads the store alone, so a pick whose
    /// Job someone else deleted falls back to the first Job.
    static func shownJobID(store: LoadProfileStore) -> String? {
        store.selectedProfileID.flatMap { store.profile(id: $0) }?.id ?? store.profiles.first?.id
    }

    var selectedProfile: LoadProfile? {
        Self.shownJobID(store: profileStore).flatMap { profileStore.profile(id: $0) }
    }

    /// The comparison is a multi-candidate search over the horizon, so it is
    /// resolved once per body pass, outside any timeline: only the freshness
    /// label moves with the minute tick. The scroll view and its refresh control
    /// sit outside a timeline too, so neither the estimator nor a pull-to-refresh
    /// is at the mercy of the tick.
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                screenContent
            }
            .padding(20)
            .coordinateSpace(name: Self.scrollContentSpace)
            .frame(maxWidth: SectionTheme.maxContentWidth)
            .frame(maxWidth: .infinity)
        }
        // Measured against the edge below the bar: visibility APIs count content
        // under the translucent bar as on screen, so the hero would seem visible too long.
        .onScrollGeometryChange(for: Double.self) { geometry in
            geometry.contentOffset.y + geometry.contentInsets.top
        } action: { _, visibleTop in
            heroTracking.visibleTop = visibleTop
            updateHeroVisibility()
        }
        .refreshable {
            await coordinator.loadTimingDetailRefreshed()
            await coordinator.refreshBatteryHold()
            await profileStore.refresh()
        }
        .background { SectionTheme.loadTiming.screenBackground }
        .navigationTitle("Smart Shift")
        .inlineNavigationTitle()
        .toolbar {
            ToolbarItem(placement: .principal) {
                SmartShiftBarTitle(recommendation: heroIsVisible ? nil : barRecommendation)
            }
            ToolbarItemGroup(placement: .primaryAction) {
                if !showsHoldAccessory {
                    Button {
                        coordinator.isBatteryHoldSheetPresented = true
                    } label: {
                        BatteryHoldToolbarLabel(state: coordinator.batteryHold, now: .now)
                    }
                    .accessibilityLabel(
                        BatteryHoldPresentation.toolbarAccessibilityLabel(state: coordinator.batteryHold, at: .now)
                    )
                    .accessibilityIdentifier("battery-hold-toolbar")
                }
                Button("Manage Jobs", systemImage: "gearshape") { isProfileSheetPresented = true }
                    .accessibilityLabel("Manage Jobs")
            }
        }
        .sheet(isPresented: $isJobPickerPresented) {
            jobPicker
        }
        .sheet(isPresented: $isProfileSheetPresented) {
            LoadProfilesSheet(store: profileStore)
        }
        .sheet(isPresented: $isCarSheetPresented) {
            if let car = selectedProfile, car.kind == .car {
                CarQuickEditSheet(store: profileStore, carID: car.id, shownCharge: shownCarCharge(for: car))
            }
        }
        .sheet(isPresented: $isSolarForecastSheetPresented) {
            SolarForecastSettingsSheet(coordinator: coordinator, site: site)
        }
        .sheet(isPresented: $isCalendarSettingsPresented) { calendarSettingsSheet }
        .sheet(isPresented: $isTripsSheetPresented) { tripsMapSheet }
        .sheet(item: $editingCarDraft) { draft in carProfileEditorSheet(draft) }
        .sheet(item: $detailsSnapshot) { snapshot in
            SmartShiftDetailsView(
                snapshot: snapshot, solarForecast: { await coordinator.solarForecastDiagnostics() },
                onOpenSolarSettings: {
                    detailsSnapshot = nil
                    isSolarForecastSheetPresented = true
                })
        }
        .task { await coordinator.loadTimingDetailAppeared() }
        .task(id: isSelected) {
            if isSelected { await profileStore.refreshIfStale() }
        }
        .onChange(of: coordinator.focusedEvVehicleJobID, initial: true) { _, jobID in
            guard let jobID else { return }
            selectJob(jobID)
            coordinator.focusedEvVehicleJobID = nil
        }
        .onChange(of: isCarSheetPresented) { wasPresented, isNowPresented in
            if wasPresented && !isNowPresented {
                Task { await coordinator.refreshEvCalendarForecast(forceSync: false, bypassCooldown: true) }
            }
        }
        .onChange(of: isProfileSheetPresented) { wasPresented, isNowPresented in
            if wasPresented && !isNowPresented {
                Task { await coordinator.refreshEvCalendarForecast(forceSync: false, bypassCooldown: true) }
            }
        }
        .jobsErrorAlert(profileStore, isSuppressed: isPresentingSheet)
        .onDisappear { coordinator.solarSurfaceDisappeared() }
        .task(id: "\(coordinator.selectedSiteID):\(coordinator.isForeground)") {
            await refreshBatteryHoldWhileVisible()
        }
        .onChange(of: coordinator.isForeground) { _, isForeground in
            guard isForeground else { return }
            // TabView retains this observer after switching to another tab.
            Task { await coordinator.loadTimingDetailForegrounded(isSelected: isSelected) }
            if isSelected { Task { await profileStore.refreshIfStale() } }
        }
    }

    /// True while any sheet this screen presents is up. An alert can't show over one, so a failed write
    /// waits (the store keeps its message) and appears when the last sheet closes.
    var isPresentingSheet: Bool {
        isProfileSheetPresented || isCarSheetPresented || isJobPickerPresented
            || isSolarForecastSheetPresented || isCalendarSettingsPresented
            || isTripsSheetPresented || editingCarDraft != nil || detailsSnapshot != nil
    }

    func refreshBatteryHoldWhileVisible() async {
        guard coordinator.isForeground else { return }
        var force = true
        while !Task.isCancelled {
            await coordinator.refreshBatteryHold(force: force)
            force = false
            do { try await Task.sleep(for: .seconds(60)) } catch { return }
        }
    }

    func jobCard(_ state: SmartShiftState) -> some View {
        LoadTimingCard {
            switch state.screen.content {
            case .verdict(let verdict):
                carSummaryRow
                SmartShiftVerdictView(
                    verdict: verdict, isSelected: isSelected,
                    onOpenDetails: { detailsSnapshot = detailsSnapshot(state, verdict: verdict, selected: $0) },
                    onOpenSolarSettings: { isSolarForecastSheetPresented = true },
                    onHeroFrameChange: heroFrameChanged)
                    .id(state.profile?.id)
                    .onChange(of: verdict.title, initial: true) { _, title in barRecommendation = title }
                    .onDisappear { barRecommendation = nil }
                jobRows(hint: state.hint)
                SmartShiftJobsOfflineNote(store: profileStore)
            case .blocked(let message):
                // A car at its target is "blocked" (nothing to charge); its charge must stay editable.
                carSummaryRow
                if let profile = selectedProfile, LoadTimingPresentation.carSummary(profile) == nil {
                    Text(profile.name)
                        .font(.title3.weight(.bold))
                        .fixedSize(horizontal: false, vertical: true)
                }
                Label(message, systemImage: "exclamationmark.triangle")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                jobRows(hint: nil)
                SmartShiftJobsOfflineNote(store: profileStore)
            case .loading:
                SmartShiftCheckingSolarRow()
                    .frame(maxWidth: .infinity, minHeight: 120, alignment: .leading)
            case .noJobs:
                Text("Add a Job").font(.headline)
                Text("Add a job to see when it's cheapest to run.").foregroundStyle(.secondary)
                Button("Add a Job", systemImage: "plus") { isProfileSheetPresented = true }
                    .frame(minHeight: 44)
            }
        }
    }

    @ViewBuilder
    func jobRows(hint: BetterJobHint?) -> some View {
        if profileStore.profiles.count > 1 {
            Divider()
            Button {
                isJobPickerPresented = true
            } label: {
                disclosureRow("Try another job")
            }
            .buttonStyle(.plain)
            if let hint {
                Button {
                    selectJob(hint.id)
                } label: {
                    Label(hint.text, systemImage: profileStore.profile(id: hint.id)
                        .map(JobGlyphs.symbol(for:)) ?? "lightbulb")
                        .font(.subheadline)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(.tint)
                .accessibilityHint("Switches to this job")
            }
        }
    }

    func selectJob(_ id: String) {
        try? profileStore.selectProfile(id: id)
    }

    func disclosureRow(_ title: String) -> some View {
        HStack {
            Text(title)
            Spacer()
            Image(systemName: "chevron.right")
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.tertiary)
        }
        .foregroundStyle(.tint)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }

    var noResponseJobCard: some View {
        let selected = selectedProfile
        return LoadTimingCard {
            if let selected {
                Text(selected.name).font(.title2.bold())
            }
            Text(LoadTimingPresentation.noResponseRecommendationMessage.title).font(.headline)
            Text(LoadTimingPresentation.noResponseRecommendationMessage.detail)
                .foregroundStyle(.secondary)
            if profileStore.profiles.count > 1 {
                Button("Try Another Job", systemImage: "arrow.left.arrow.right") { isJobPickerPresented = true }
                    .frame(minHeight: 44)
            } else if selected == nil {
                Button("Add a Job", systemImage: "plus") { isProfileSheetPresented = true }
                    .frame(minHeight: 44)
            }
        }
    }

    private var calendarSettingsSheet: some View {
        NavigationStack {
            EvCalendarSettingsView(coordinator: coordinator, siteID: site.id)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") { isCalendarSettingsPresented = false }
                    }
                }
        }
    }

    private var tripsMapSheet: some View {
        NavigationStack {
            EvTripsMapSection(
                api: coordinator.evCalendarAPI,
                siteID: site.id,
                focusedVehicleJobID: selectedProfile?.kind == .car ? selectedProfile?.id : nil
            ) { updated in
                Task { await coordinator.applyEvCalendarForecast(updated) }
            }
            .navigationTitle("Upcoming Trips")
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { isTripsSheetPresented = false }
                }
            }
        }
    }

    var jobPicker: some View {
        NavigationStack {
            List {
                ForEach(profileStore.profiles) { profile in
                    Button {
                        selectJob(profile.id)
                        isJobPickerPresented = false
                    } label: {
                        Label(LoadTimingPresentation.profileChipTitle(profile),
                              systemImage: JobGlyphs.symbol(for: profile))
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    }
                    .accessibilityLabel(LoadTimingPresentation.profileChipAccessibilityLabel(profile))
                }
            }
            .navigationTitle("Choose a Job")
            .inlineNavigationTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { isJobPickerPresented = false }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    func metadata(_ response: MobileBillResponse, usesSolar: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            let cycleStart = DashboardPresentation.date(
                response.currentBill.cycleStart, timeZoneIdentifier: timeZone, dateStyle: .short)
            let cycleEnd = DashboardPresentation.date(
                response.currentBill.cycleEnd, timeZoneIdentifier: timeZone, dateStyle: .short)
            Text("Billing cycle \(cycleStart) – \(cycleEnd)")
            Text(LoadTimingPresentation.sourceTimeSummary(response.sources.energyDataThrough, timeZone: timeZone))
            let calculatedAt = DashboardPresentation.date(
                response.sources.calculatedAt, timeZoneIdentifier: timeZone,
                dateStyle: .medium, timeStyle: .short)
            Text("Calculated \(calculatedAt)")
            LoadTimingFreshnessLabel(
                isUnavailable: coordinator.bill.isUnavailable,
                energyDataThrough: response.sources.energyDataThrough,
                announcesFreshness: false
            )
            if let source = coordinator.attributionDescriptor(usesSolar: usesSolar) {
                SolarForecastAttributionView(descriptor: source)
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 4)
        .accessibilityElement(children: .contain)
    }
}
