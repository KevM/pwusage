import PWUsageCore
import SwiftUI
import UIKit
import UserNotifications

struct LoadTimingView: View {
    @Environment(\.openURL) private var openURL
    @ObservedObject var coordinator: DashboardCoordinator
    let site: MobileSite
    let isSelected: Bool
    /// Runs the launch site check again when it failed, so a pull can bring the page back.
    var retrySiteCheck: (() async -> Void)?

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
    /// The car whose charge sheet is open, fixed when it opened so a switch of job can't change it.
    @State var carSheet: SmartShiftCarSheetTarget?
    @State var isSolarForecastSheetPresented = false
    @State var isCalendarSettingsPresented = false
    /// The full-screen trips map while it is open, opened by "See all trips" or a tap on the page's map. It is
    /// made when opened, so it holds the car, home and sign-in it was opened for.
    @State var allTrips: EvTripsModel?
    @State var editingJobDraft: ProfileDraft?
    @State var jobEditorError: String?
    /// True while Retry's fetch runs, so the button can't start a second one.
    @State var isRetrying = false
    @State var detailsSnapshot: SmartShiftDetailsSnapshot?
    /// Set when the details sheet asks for the solar settings; the second sheet opens once the first is gone.
    @State var solarHandoff = SmartShiftSheetHandoff()
    @State var pickedChoice: PickedChoice?
    /// Bumped when the answer goes stale on its own (see `SmartShiftRefreshTimes`), to run a body pass.
    @State var staleRefreshes = 0
    /// By job, the `generatedAt` of the forecast on screen when the owner last set that car's level: it
    /// predates the edit.
    @State var forecastsBeforeEdit: [String: String] = [:]
    /// False once the answer headline scrolls away, which moves it into the bar under the title.
    @State var heroIsVisible = true
    @State var heroTracking = ScrollHero.Tracking()
    /// The answer on screen and the job it belongs to, kept for the bar, which sits outside the
    /// once-per-pass evaluation.
    @State var barAnswer = SmartShiftBarAnswer()
    /// Every job's short answer, kept for the title menu for the same reason.
    @State var menuAnswers: [String: SmartShiftAnswer] = [:]

    /// The trip picked on the page and where the map looks, kept here because the page rebuilds its trips when the
    /// width crosses the two-column line.
    @State var tripMap = SmartShiftTripMapState()

    /// What re-arms the page's refresh task: the next time one is due, and how many have fired.
    struct RefreshKey: Equatable {
        let dueAt: Date?
        let count: Int
    }

    /// What re-runs the reminder link: the link itself, and the jobs it may be waiting for.
    struct ReminderLinkKey: Equatable {
        let jobID: String?
        let loadState: JobsLoadState
        let jobIDs: [String]
    }

    /// The start time chosen in the details sheet for one job, so reopening the sheet lands on it.
    struct PickedChoice: Equatable {
        let jobID: String
        let choice: SmartShiftChoiceID
    }

    /// `profileStore` is an autoclosure so a caller that builds one on every
    /// body pass only has it built once, like the `StateObject` it feeds.
    init(
        coordinator: DashboardCoordinator, site: MobileSite, isSelected: Bool = true,
        profileStore: @autoclosure @escaping () -> LoadProfileStore,
        retrySiteCheck: (() async -> Void)? = nil
    ) {
        self.coordinator = coordinator
        self.site = site
        self.isSelected = isSelected
        self.retrySiteCheck = retrySiteCheck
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

    /// The answer is resolved once per body pass, outside any timeline, and the scroll views and their
    /// refresh control sit outside one too, so neither the estimator nor a pull-to-refresh is at the mercy
    /// of a tick.
    var body: some View {
        presentingSheets(
            screenContent
                .refreshable { await refreshAll() }
                .background { SectionTheme.loadTiming.screenBackground.ignoresSafeArea() }
                .navigationTitle("Smart Shift")
                .inlineNavigationTitle()
                .toolbar { toolbarContent }
        )
        .task { await coordinator.loadTimingDetailAppeared() }
        .task(id: isSelected) {
            if isSelected { await profileStore.refreshIfStale() }
        }
        .task(id: expiryWatch) { await watchPlanExpiry() }
        .task(id: tripsLoadKey) {
            guard tripsLoadKey != nil else { return }
            await coordinator.refreshEvTripsIfNeeded(force: false)
            // The wait outlives a switch to another job, which may have no map to fetch stops for.
            guard !Task.isCancelled else { return }
            // The stops wait for the trips: they are fetched for the planned ones.
            await coordinator.refreshEvMapStopsIfNeeded(force: false)
        }
        // Stops follow the planned trips while the page is open (a trip excluded in the sheet, say), through the
        // same gate as everywhere else rather than a forced fetch.
        .task(id: EvMapStops.plannedKeys(of: coordinator.evTrips)) {
            guard tripsLoadKey != nil else { return }
            await coordinator.refreshEvMapStopsIfNeeded(force: false)
        }
        .task(id: ReminderLinkKey(
            jobID: coordinator.focusedEvVehicleJobID, loadState: profileStore.loadState,
            jobIDs: profileStore.profiles.map(\.id))) {
                await applyReminderLink()
        }
        .onChange(of: profileStore.profiles.map(\.id)) { _, ids in
            // A car deleted elsewhere closes its charge sheet and its full-screen trips rather than leaving
            // them blank.
            carSheet = carSheet?.staying(jobIDs: ids)
            if let model = allTrips, !model.isOpen(forJobs: ids) { allTrips = nil }
        }
        // These are here and not on the page, which gives way to the loading page and takes its handlers with it:
        // another job has other trips, so its pick and map position start over, and a trip that is gone can't
        // stay picked.
        .onChange(of: Self.shownJobID(store: profileStore)) { tripMap.reset() }
        .onChange(of: coordinator.evTrips.map(\.stableKey)) { _, keys in tripMap.selection.reconcile(with: keys) }
        .onChange(of: profileStore.lastLevelEdit) { _, edit in
            guard let edit else { return }
            forecastsBeforeEdit[edit.jobID] = coordinator.evForecastState.forecast?.generatedAt
        }
        .onChange(of: isProfileSheetPresented) { wasPresented, isNowPresented in
            if wasPresented && !isNowPresented { refreshCalendarForecast() }
        }
        .jobsErrorAlert(profileStore, isSuppressed: isPresentingSheet)
        .onDisappear { coordinator.solarSurfaceDisappeared() }
        .task(id: batteryHoldPollKey) {
            await refreshBatteryHoldWhileVisible()
        }
        .onChange(of: coordinator.isForeground) { _, isForeground in
            guard isForeground else { return }
            // TabView retains this observer after switching to another tab.
            Task { await coordinator.loadTimingDetailForegrounded(isSelected: isSelected) }
            if isSelected { Task { await profileStore.refreshIfStale() } }
        }
    }

    @ToolbarContentBuilder private var toolbarContent: some ToolbarContent {
        if showsEvNotificationButton {
            ToolbarItem(placement: .topBarLeading) {
                evNotificationButton
            }
        }
        ToolbarItem(placement: .principal) {
            SmartShiftTitleMenu(
                jobs: SmartShiftTitleMenu.items(jobs: profileStore.profiles, answers: menuAnswers),
                selectedID: Self.shownJobID(store: profileStore),
                answerInBar: heroIsVisible ? nil : barAnswer.headline,
                onSelect: selectJob,
                onManage: { isProfileSheetPresented = true })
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
            jobMenu
        }
    }

    private var showsEvNotificationButton: Bool {
        selectedProfile?.kind == .car
            && coordinator.loadedEvForecast?.hasCalendars == true
            && coordinator.evChargeNotificationScheduler != nil
    }

    private var evNotificationButton: some View {
        let status = coordinator.evNotificationStatus
        let symbol: String = switch status {
        case .authorized, .provisional, .ephemeral: "bell.fill"
        case .denied: "bell.slash"
        case .notDetermined: "bell"
        @unknown default: "bell"
        }
        let label: String = switch status {
        case .authorized, .provisional, .ephemeral: "Charging notifications on"
        case .denied: "Charging notifications off"
        case .notDetermined: "Notify me when to plug in"
        @unknown default: "Charging notifications"
        }
        return Button {
            if status == .notDetermined {
                Task { await coordinator.enableEvChargeNotifications() }
            } else if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                openURL(url)
            }
        } label: {
            Image(systemName: symbol)
                .foregroundStyle(status == .authorized || status == .provisional || status == .ephemeral
                    ? Color.emphasis : Color.primary)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel(label)
        .accessibilityHint(status == .notDetermined ? "" : "Opens notification settings")
        .accessibilityIdentifier("ev-notifications-toolbar")
    }

    /// The ••• menu: this job's settings, the calendars for a car, and the jobs list.
    private var jobMenu: some View {
        Menu {
            if let job = selectedProfile {
                Button("Edit \(job.name)", systemImage: "pencil") { openJobEditor() }
            }
            if selectedProfile?.kind == .car, coordinator.evCalendarAPI != nil {
                Button("EV Calendars", systemImage: "calendar") { isCalendarSettingsPresented = true }
            }
            Button(SmartShiftTitleMenu.manageTitle, systemImage: "gearshape") { isProfileSheetPresented = true }
        } label: {
            Image(systemName: "ellipsis.circle")
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("More")
    }

    /// Pull to refresh asks for a new forecast and calendar sync, and forces a car page's trips and map stops.
    func refreshAll() async {
        await retrySiteCheck?()
        await coordinator.loadTimingDetailRefreshed()
        if tripsLoadKey != nil {
            await coordinator.refreshEvTripsIfNeeded(force: true)
            await coordinator.refreshEvMapStopsIfNeeded(force: true)
        }
        await coordinator.refreshBatteryHold()
        await profileStore.refresh()
    }

    /// Asks for a new plan the moment one has run out, whatever the page is showing: the request lives in its own
    /// task, because the page gives way to the loading page as the plan is judged expired and this one ends
    /// with the view's redraw. Until then it waits for the end of the soonest plan, and redraws to judge it.
    private var expiryWatch: SmartShiftExpiryWatch {
        SmartShiftExpiryWatch(state: coordinator.evForecastState, isSelected: isSelected, now: coordinator.now())
    }

    private func watchPlanExpiry() async {
        let watch = expiryWatch
        if watch.expired != nil {
            Task { await coordinator.refetchExpiredEvForecast() }
            return
        }
        guard let next = watch.next else { return }
        let delay = max(0, next.timeIntervalSince(coordinator.now())) + 1
        do { try await Task.sleep(for: .seconds(delay)) } catch { return }
        Task { await coordinator.refetchExpiredEvForecast() }
        staleRefreshes &+= 1
    }

    /// Set while a car with a calendar is on screen in the selected tab, so trips load only when they are
    /// shown. It changes with the plan, which fetches them again.
    var tripsLoadKey: String? {
        guard isSelected, let job = selectedProfile, job.kind == .car,
              let forecast = coordinator.loadedEvForecast, forecast.hasCalendars else { return nil }
        return "\(job.id):\(forecast.generatedAt)"
    }

    /// True while any sheet this screen presents is up. An alert can't show over one, so a failed write
    /// waits (the store keeps its message) and appears when the last sheet closes.
    var isPresentingSheet: Bool {
        isProfileSheetPresented || carSheet != nil || isSolarForecastSheetPresented
            || isCalendarSettingsPresented || allTrips != nil || editingJobDraft != nil
            || detailsSnapshot != nil
    }

    private var batteryHoldPollKey: String {
        let active = coordinator.batteryHold.response?.hold != nil
        return "\(coordinator.selectedSiteID):\(coordinator.isForeground):\(isSelected):\(active)"
    }

    func refreshBatteryHoldWhileVisible() async {
        guard coordinator.isForeground else { return }
        let hasActiveHold = coordinator.batteryHold.response?.hold != nil
        guard isSelected || hasActiveHold else { return }
        var force = !hasActiveHold
        while !Task.isCancelled {
            await coordinator.refreshBatteryHold(force: force)
            force = false
            guard coordinator.batteryHold.response?.hold != nil else { return }
            do { try await Task.sleep(for: .seconds(60)) } catch { return }
        }
    }

    func selectJob(_ id: String) {
        try? profileStore.selectProfile(id: id)
    }

    /// Opens the car a reminder named. A link that arrives before the jobs have loaded waits for them; one
    /// whose job isn't there once they have is dropped (after one fresh fetch, in case the list is old). A home
    /// switch or sign-out clears it in the coordinator.
    func applyReminderLink() async {
        guard let jobID = coordinator.focusedEvVehicleJobID, site.id == coordinator.selectedSiteID else { return }
        func action() -> SmartShiftReminderLink.Action {
            SmartShiftReminderLink.action(
                jobID: jobID, jobIDs: profileStore.profiles.map(\.id), loadState: profileStore.loadState)
        }
        var next = action()
        if next == .drop {
            await profileStore.refresh()
            guard coordinator.focusedEvVehicleJobID == jobID else { return }
            next = action()
        }
        switch next {
        case .select:
            selectJob(jobID)
            coordinator.focusedEvVehicleJobID = nil
        case .drop:
            coordinator.focusedEvVehicleJobID = nil
        case .wait:
            break
        }
    }

    /// Fetches the plan again once the jobs store has sent the person's edits, so it answers from them.
    func refreshCalendarForecast() {
        let siteID = site.id
        Task { await coordinator.refreshEvCalendarForecast(afterJobEditsIn: profileStore, siteID: siteID) }
    }
}
