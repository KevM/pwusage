import PWUsageCore
import SwiftUI

/// Maps server-reported calendar sync statuses (`EvCalendarSubscription.lastStatus`) into
/// calm, actionable user-facing copy shared by Settings and Smart Shift.
enum EvCalendarSyncStatusPresentation {
    struct Summary {
        let label: String
        let detail: String?
        let systemImage: String
        let color: Color
        let isProblem: Bool
    }

    static func summary(for status: String?) -> Summary {
        switch status {
        case "ok", "not_modified":
            Summary(label: "Synced", detail: nil, systemImage: "checkmark.circle.fill", color: .green, isProblem: false)
        case "no_home_location":
            warning("Home address needed", "Add your home address in Site Settings to calculate drive distances.")
        case "no_cars":
            warning("EV setup needed", "Add an electric car with driving efficiency in Smart Shift → Manage Jobs.")
        case "maps_unavailable":
            warning("Routing unavailable", "Apple Maps routing is not configured on this server.")
        case "too_large":
            failure("Calendar too large", "This feed exceeded the size limit. Try linking a smaller calendar.")
        case "not_calendar":
            failure("Not an .ics feed", "Link did not return a calendar file. Check that you copied the iCal link.")
        case "http_error", "network", "timeout", "too_many_redirects", "blocked_address":
            failure("Could not reach calendar", "Check that the link is still active and reachable via HTTPS.")
        case "maps_rate_limited", "maps_error":
            Summary(
                label: "Routing temporarily busy", detail: "Will retry on the next refresh.",
                systemImage: "clock.badge.exclamationmark", color: .orange, isProblem: true
            )
        case nil:
            Summary(label: "Pending sync", detail: nil, systemImage: "clock", color: .secondary, isProblem: false)
        default:
            warning("Sync issue", "Tap Sync to try again.")
        }
    }

    private static func warning(_ label: String, _ detail: String) -> Summary {
        Summary(
            label: label, detail: detail,
            systemImage: "exclamationmark.triangle.fill", color: .orange, isProblem: true
        )
    }

    private static func failure(_ label: String, _ detail: String) -> Summary {
        Summary(label: label, detail: detail, systemImage: "xmark.circle.fill", color: .red, isProblem: true)
    }

    /// A server timestamp as "Dec 12, 2026 at 3:30 PM", or nil when it doesn't parse.
    static func lastChecked(_ iso: String, locale: Locale) -> String? {
        let withFrac = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        let plain = Date.ISO8601FormatStyle(includingFractionalSeconds: false)
        guard let date = (try? withFrac.parse(iso)) ?? (try? plain.parse(iso)) else { return nil }
        return date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: locale))
    }

    static func formatError(_ error: Error, fallback: String) -> String {
        if case PWUsageAPIError.requestRejected(statusCode: 404, _) = error {
            return "EV Calendar API (404) is not available on this server yet."
        }
        return (error as? PWUsageAPIError)?.errorDescription ?? fallback
    }
}

/// Settings › EV Calendars: the linked calendars (+ to add, tap to edit, swipe to delete), charging
/// notifications, and ignored places.
struct EvCalendarSettingsView: View {
    static let removeMessage = "Smart Shift will stop planning around its drives."

    static func displayName(_ subscription: EvCalendarSubscription) -> String {
        subscription.label.isEmpty ? subscription.urlHost : subscription.label
    }

    @Environment(\.scenePhase) private var scenePhase
    @ObservedObject var coordinator: DashboardCoordinator
    let siteID: String

    @State private var model: EvCalendarSettingsModel
    @State private var isAddPresented = false
    @State private var pendingRemoval: EvCalendarSubscription?
    @State private var newIgnoredPlace = ""

    init(coordinator: DashboardCoordinator, siteID: String) {
        self.coordinator = coordinator
        self.siteID = siteID
        _model = State(initialValue: EvCalendarSettingsModel(
            siteID: siteID, api: coordinator.evCalendarAPI,
            refreshForecast: { [coordinator] in
                _ = await coordinator.refreshEvCalendarForecast(forceSync: false, bypassCooldown: true)
            },
            syncForecast: { [coordinator] in _ = await coordinator.refreshEvCalendarForecast(forceSync: true) },
            applyForecast: { [coordinator] in await coordinator.applyEvCalendarForecast($0) }
        ))
    }

    var body: some View {
        List {
            if let message = model.errorMessage {
                Label(message, systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
            calendarsContent
            if !model.subscriptions.isEmpty {
                if coordinator.evForecastRefreshFailed {
                    Text("Could not refresh calendar trips. Try syncing again.")
                } else if let forecast = coordinator.loadedEvForecast, forecast.siteId == siteID,
                          let summary = forecast.calendarSummary {
                    Text(summary).font(.footnote)
                }
                ChargingNotificationsSection(status: coordinator.evNotificationStatus) {
                    Task { await coordinator.enableEvChargeNotifications() }
                }
            }
            ignoredPlacesSection
        }
        .navigationTitle("EV Calendars")
        .inlineNavigationTitle()
        .toolbar { toolbarContent }
        .sheet(isPresented: $isAddPresented) { EvCalendarAddSheet(model: model) }
        .confirmationDialog(
            pendingRemoval.map { "Remove \(Self.displayName($0))?" } ?? "",
            isPresented: Binding(get: { pendingRemoval != nil }, set: { if !$0 { pendingRemoval = nil } }),
            titleVisibility: .visible,
            presenting: pendingRemoval
        ) { subscription in
            Button("Remove", role: .destructive) { Task { await model.delete(subscription.id) } }
            Button("Cancel", role: .cancel) {}
        } message: { _ in
            Text(Self.removeMessage)
        }
        .task(id: siteID) {
            await model.load()
            await coordinator.syncEvNotificationsIfNeeded()
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await coordinator.syncEvNotificationsIfNeeded() } }
        }
    }

    @ToolbarContentBuilder private var toolbarContent: some ToolbarContent {
        ToolbarItemGroup(placement: .primaryAction) {
            if !model.subscriptions.isEmpty {
                if model.isSyncing {
                    ProgressView()
                } else {
                    Button("Sync") { Task { await model.syncNow() } }
                }
            }
            Button { isAddPresented = true } label: {
                Image(systemName: "plus")
            }
            .accessibilityLabel("Add Calendar")
        }
    }

    @ViewBuilder private var calendarsContent: some View {
        switch model.phase {
        case .loading:
            HStack(spacing: 10) {
                ProgressView()
                Text("Loading calendars…").foregroundStyle(.secondary)
            }
        case .failed(let message):
            Label(message, systemImage: "exclamationmark.triangle.fill")
                .font(.footnote)
                .foregroundStyle(.red)
        case .loaded where model.subscriptions.isEmpty:
            Section {
                EvCalendarEmptyStateCard { isAddPresented = true }
            }
        case .loaded:
            Section("Linked Calendars") {
                ForEach(model.subscriptions) { subscription in
                    NavigationLink {
                        EvCalendarEditView(model: model, subscriptionID: subscription.id)
                    } label: {
                        subscriptionRow(subscription)
                    }
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button("Delete", role: .destructive) { pendingRemoval = subscription }
                    }
                }
            }
        }
    }

    private func subscriptionRow(_ subscription: EvCalendarSubscription) -> some View {
        let status = EvCalendarSyncStatusPresentation.summary(for: subscription.lastStatus)
        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(Self.displayName(subscription))
                        .font(.subheadline.weight(.semibold))
                    Text("\(subscription.urlHost) · Max \(Int(subscription.maxRoundTripMiles)) mi")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Label(status.label, systemImage: status.systemImage)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(status.color)
            }
            if let detail = status.detail {
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(status.color)
            }
        }
        .padding(.vertical, 2)
    }

    private var ignoredPlacesSection: some View {
        Section {
            ForEach(model.ignoredLocations) { entry in
                Text(entry.label)
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button("Delete", role: .destructive) {
                            Task { await model.removeIgnoredPlace(entry.id) }
                        }
                    }
            }
            HStack {
                TextField("Add place or address to ignore", text: $newIgnoredPlace)
                    .onSubmit { addIgnoredPlace() }
                Button("Add") { addIgnoredPlace() }
                    .disabled(newIgnoredPlace.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
        } header: {
            Text("Ignored Places")
        } footer: {
            Text("Events at ignored places are skipped automatically without storing raw addresses.")
        }
    }

    private func addIgnoredPlace() {
        let place = newIgnoredPlace
        Task {
            if await model.addIgnoredPlace(place) { newIgnoredPlace = "" }
        }
    }
}
