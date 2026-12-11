import PWUsageCore
import SwiftUI

struct BatteryHoldSheet: View {
    @ObservedObject var coordinator: DashboardCoordinator
    let site: MobileSite
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.reconnectTesla) private var reconnectTesla
    @Environment(BatteryHoldActivityCoordinator.self) private var liveActivities: BatteryHoldActivityCoordinator?

    var body: some View {
        NavigationStack {
            TimelineView(.periodic(from: .now, by: 30)) { context in
                Form {
                    Section {
                        Text("Keeps a big job, like charging the car, from running down your \(site.name) Powerwall.")
                    }
                    if let response = coordinator.batteryHold.response {
                        if let notice = response.notice {
                            BatteryHoldNoticeSection(
                                notice: notice, canDismiss: canControl(at: context.date),
                                onDismiss: dismissNotice)
                        }
                        if !coordinator.batteryHold.statusIsCurrent(at: context.date) {
                            Section {
                                Label("Showing last confirmed status", systemImage: "clock.badge.exclamationmark")
                                    .foregroundStyle(.secondary)
                                Text("Current status is needed before changing Battery Saver. Try again to update it.")
                            }
                        }
                        if let hold = response.hold {
                            BatteryHoldActiveSection(
                                hold: hold, timeZone: timeZone, now: context.date,
                                canRestore: canControl(at: context.date), onRestore: restore,
                                liveActivity: liveActivities?.offer(forHoldID: hold.id),
                                // Only confirmed status is shown as current; starting a display never changes the hold.
                                canShowLiveActivity: coordinator.batteryHold.statusIsCurrent(at: context.date),
                                onShowLiveActivity: { showLiveActivity(hold) }
                            )
                        } else {
                            BatteryHoldSetupSection(
                                stateOfCharge: coordinator.batteryHoldStateOfCharge(at: context.date),
                                hasTariff: hasTariff,
                                requiresReserveChoice: coordinator.batteryHold.requiresReserveChoice,
                                canStart: BatteryHoldPresentation.canStart(
                                    state: coordinator.batteryHold,
                                    stateOfCharge: coordinator.batteryHoldStateOfCharge(at: context.date),
                                    hasTariff: hasTariff, at: context.date
                                ),
                                onStart: start
                            )
                            .id(coordinator.selectedSiteID)
                        }
                    } else if !coordinator.batteryHold.isRefreshing {
                        ContentUnavailableView("Battery Saver Unavailable", systemImage: "battery.0percent",
                                               description: Text("Refresh to load the current Battery Saver status."))
                    }
                    if coordinator.batteryHold.isBusy {
                        Section {
                            ProgressView(
                                coordinator.batteryHold.isSubmitting
                                    ? "Updating Battery Saver…" : "Loading Battery Saver…")
                        }
                    }
                    if let failure = coordinator.batteryHold.failure {
                        Section {
                            Text(failure.message).foregroundStyle(.secondary)
                            if failure == .needsReauthentication {
                                Button(
                                    "Reconnect Tesla Account",
                                    systemImage: "person.crop.circle.badge.checkmark", action: reconnect)
                                    .disabled(reconnectTesla == nil || coordinator.batteryHold.isBusy)
                            }
                        }
                    }
                    if needsRetry(at: context.date) {
                        Section {
                            Button("Try Again", systemImage: "arrow.clockwise", action: refresh)
                                .disabled(coordinator.batteryHold.isBusy)
                        }
                    }
                }
            }
            .navigationTitle("Battery Saver")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", action: close).disabled(coordinator.batteryHold.isSubmitting)
                }
            }
            .refreshable { await refreshData() }
            .task(id: scenePhase) { await refreshWhileActive() }
            .onChange(of: coordinator.selectedSiteID) { _, _ in dismiss() }
        }
        .interactiveDismissDisabled(coordinator.batteryHold.isSubmitting)
    }

    private func needsRetry(at now: Date) -> Bool {
        guard !coordinator.batteryHold.isBusy,
              coordinator.batteryHold.failure != .needsReauthentication else { return false }
        return !coordinator.batteryHold.statusIsCurrent(at: now)
            || (coordinator.batteryHold.response?.hold == nil && coordinator.batteryHoldStateOfCharge(at: now) == nil)
    }

    private var hasTariff: Bool {
        if let hasTariff = coordinator.bill.response?.loadTiming?.hasTariff {
            return hasTariff
        }
        let label = coordinator.loadTimingProjection(at: .now).activeTariff
        return DashboardPresentation.hasActiveTariff(label: label)
    }

    private var timeZone: String {
        coordinator.today.response?.timeZone.identifier ?? coordinator.bill.response?.site.timezone
            ?? TimeZone.current.identifier
    }

    private func canControl(at now: Date) -> Bool {
        BatteryHoldPresentation.canControl(state: coordinator.batteryHold, at: now)
    }

    private func close() { dismiss() }
    private func start(_ choice: BatteryHoldChoice) { send(.park(choice)) }
    private func restore() { send(.restore) }
    private func dismissNotice() { send(.dismiss) }

    private func showLiveActivity(_ hold: BatteryHold) {
        guard coordinator.selectedSiteID == site.id else { return }
        liveActivities?.show(hold, siteID: site.id, timeZone: timeZone)
    }

    private func send(_ command: BatteryHoldCommand) {
        guard coordinator.selectedSiteID == site.id else { return }
        Task { await coordinator.sendBatteryHoldCommand(command) }
    }

    private func reconnect() {
        guard let reconnectTesla else { return }
        dismiss()
        Task { await reconnectTesla.perform() }
    }

    private func refresh() { Task { await refreshData() } }

    private func refreshData() async {
        guard coordinator.selectedSiteID == site.id else { return }
        await coordinator.refreshAll(trigger: .userGesture)
        guard coordinator.selectedSiteID == site.id, !Task.isCancelled else { return }
        await coordinator.refreshBatteryHold()
    }

    private func refreshWhileActive() async {
        guard scenePhase == .active else { return }
        var force = true
        while !Task.isCancelled, coordinator.selectedSiteID == site.id {
            await coordinator.refreshBatteryHold(force: force)
            if force, coordinator.batteryHold.response != nil,
               coordinator.batteryHold.response?.hold == nil,
               coordinator.batteryHoldStateOfCharge(at: .now) == nil {
                await coordinator.refreshAll(trigger: .automaticRecovery)
            }
            force = false
            do { try await Task.sleep(for: .seconds(60)) } catch { return }
        }
    }
}
