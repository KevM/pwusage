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

    static func formatError(_ error: Error, fallback: String) -> String {
        if case PWUsageAPIError.requestRejected(statusCode: 404, _) = error {
            return "EV Calendar API (404) is not available on this server yet."
        }
        return (error as? PWUsageAPIError)?.errorDescription ?? fallback
    }
}

struct EvCalendarSettingsView: View {
    @Environment(\.locale) private var locale
    @ObservedObject var coordinator: DashboardCoordinator
    let siteID: String

    @State private var subscriptions: [EvCalendarSubscription] = []
    @State private var ignoredLocations: [EvIgnoredLocation] = []
    @State private var isLoading = false
    @State private var isSaving = false
    @State private var errorMessage: String?

    @State private var labelInput = ""
    @State private var urlInput = ""
    @State private var taggedOnly = false
    @State private var maxRoundTripMiles = 400.0
    @State private var newIgnoredPlace = ""

    var body: some View {
        Form {
            if !subscriptions.isEmpty {
                subscriptionsSection
            }
            addCalendarSection
            if subscriptions.isEmpty {
                subscriptionsSection
            }
            ignoredLocationsSection
        }
        .navigationTitle("EV Calendars")
        .inlineNavigationTitle()
        .toolbar {
            if !subscriptions.isEmpty {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        Task { await syncNow() }
                    } label: {
                        if isSaving {
                            ProgressView()
                        } else {
                            Text("Sync")
                        }
                    }
                    .disabled(isSaving)
                }
            }
        }
        .task(id: siteID) { await load() }
    }

    private var addCalendarSection: some View {
        Section {
            TextField("Label (e.g. Personal, Family)", text: $labelInput)
            TextField("https:// or webcal:// calendar link", text: $urlInput)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Toggle("Only events with a car #tag", isOn: $taggedOnly)
            Stepper(value: $maxRoundTripMiles, in: 20 ... 1000, step: 10) {
                HStack {
                    Text("Max round trip")
                    Spacer()
                    Text("\(Int(maxRoundTripMiles)) mi")
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
            }
            Button {
                Task { await addSubscription() }
            } label: {
                HStack(spacing: 8) {
                    if isSaving {
                        ProgressView()
                    }
                    Text(isSaving ? "Adding & Syncing…" : "Add Calendar")
                }
                .frame(maxWidth: .infinity)
            }
            .disabled(isSaving || urlInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            if let errorMessage {
                Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
        } header: {
            Text("Add Calendar (.ics)")
        } footer: {
            Text(
                "Works with iCloud (Public Calendar link), Google Calendar (Secret address in iCal format), "
                    + "Outlook, and Fastmail. Turn on \"Only events with a car #tag\" when sharing one calendar "
                    + "across multiple cars. Links are encrypted at rest and never shown again."
            )
        }
    }

    private var subscriptionsSection: some View {
        Section("Linked Calendars") {
            if isLoading && subscriptions.isEmpty {
                HStack(spacing: 10) {
                    ProgressView()
                    Text("Loading calendars…")
                        .foregroundStyle(.secondary)
                }
            } else if subscriptions.isEmpty {
                Text("No calendars linked yet. Add an .ics feed above so Smart Shift can plan around upcoming drives.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else {
                ForEach(subscriptions) { sub in
                    subscriptionRow(sub)
                }
            }
        }
    }

    private func subscriptionRow(_ sub: EvCalendarSubscription) -> some View {
        let statusInfo = EvCalendarSyncStatusPresentation.summary(for: sub.lastStatus)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(sub.label.isEmpty ? sub.urlHost : sub.label)
                        .font(.subheadline.weight(.semibold))
                    Text("\(sub.urlHost) · Max \(Int(sub.maxRoundTripMiles)) mi")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Label(statusInfo.label, systemImage: statusInfo.systemImage)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(statusInfo.color)
            }
            if let detail = statusInfo.detail {
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(statusInfo.color)
            } else if let fetched = sub.lastFetchedAt, let formatted = formatTimestamp(fetched) {
                Text("Last checked \(formatted)")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            Toggle("Tagged events only", isOn: Binding(
                get: { sub.taggedOnly },
                set: { next in Task { await updateTaggedOnly(sub, taggedOnly: next) } }
            ))
            .font(.footnote)
            HStack {
                Spacer()
                Button("Remove Calendar", role: .destructive) {
                    Task { await deleteSubscription(sub) }
                }
                .font(.caption.weight(.medium))
            }
        }
        .padding(.vertical, 2)
    }

    private var ignoredLocationsSection: some View {
        Section {
            HStack {
                TextField("Add place or address to ignore", text: $newIgnoredPlace)
                Button("Add") { Task { await addIgnoredLocation() } }
                    .disabled(isSaving || newIgnoredPlace.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            if ignoredLocations.isEmpty {
                Text("No ignored places.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            } else {
                ForEach(ignoredLocations) { entry in
                    HStack {
                        Text(entry.label)
                        Spacer()
                        Button("Remove", role: .destructive) {
                            Task { await removeIgnoredLocation(entry.id) }
                        }
                        .font(.caption)
                    }
                }
            }
        } header: {
            Text("Ignored Places")
        } footer: {
            Text("Events at ignored places are skipped automatically without storing raw addresses.")
        }
    }

    private func formatTimestamp(_ iso: String) -> String? {
        let withFrac = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        let plain = Date.ISO8601FormatStyle(includingFractionalSeconds: false)
        guard let date = (try? withFrac.parse(iso)) ?? (try? plain.parse(iso)) else { return nil }
        return date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: locale))
    }

    private func load() async {
        guard let api = coordinator.evCalendarAPI else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            let response = try await api.fetchEvCalendarSubscriptions(siteID: siteID)
            subscriptions = response.subscriptions
            ignoredLocations = response.ignoredLocations
        } catch {
            errorMessage = EvCalendarSyncStatusPresentation.formatError(error, fallback: "Could not load calendars.")
        }
    }

    private func syncNow() async {
        isSaving = true
        defer { isSaving = false }
        errorMessage = nil
        await coordinator.refreshEvCalendarForecast(forceSync: true)
        await load()
    }

    private func addSubscription() async {
        guard let api = coordinator.evCalendarAPI else { return }
        isSaving = true
        defer { isSaving = false }
        errorMessage = nil
        do {
            let result = try await api.createEvCalendarSubscription(
                siteID: siteID,
                url: urlInput.trimmingCharacters(in: .whitespacesAndNewlines),
                label: labelInput.trimmingCharacters(in: .whitespacesAndNewlines),
                taggedOnly: taggedOnly,
                maxRoundTripMiles: maxRoundTripMiles
            )
            subscriptions = result.subscriptions
            urlInput = ""
            labelInput = ""
            await coordinator.refreshEvCalendarForecast(forceSync: false, bypassCooldown: true)
        } catch {
            errorMessage = EvCalendarSyncStatusPresentation.formatError(error, fallback: "Could not add calendar.")
        }
    }

    private func updateTaggedOnly(_ sub: EvCalendarSubscription, taggedOnly next: Bool) async {
        guard let api = coordinator.evCalendarAPI else { return }
        do {
            let result = try await api.updateEvCalendarSubscription(
                siteID: siteID,
                subscriptionID: sub.id,
                label: sub.label,
                taggedOnly: next,
                maxRoundTripMiles: sub.maxRoundTripMiles
            )
            subscriptions = result.subscriptions
            await coordinator.refreshEvCalendarForecast(forceSync: false, bypassCooldown: true)
        } catch {
            errorMessage = EvCalendarSyncStatusPresentation.formatError(error, fallback: "Could not update calendar.")
        }
    }

    private func deleteSubscription(_ sub: EvCalendarSubscription) async {
        guard let api = coordinator.evCalendarAPI else { return }
        do {
            subscriptions = try await api.deleteEvCalendarSubscription(siteID: siteID, subscriptionID: sub.id)
            await coordinator.refreshEvCalendarForecast(forceSync: false, bypassCooldown: true)
        } catch {
            errorMessage = EvCalendarSyncStatusPresentation.formatError(error, fallback: "Could not remove calendar.")
        }
    }

    private func addIgnoredLocation() async {
        guard let api = coordinator.evCalendarAPI else { return }
        let place = newIgnoredPlace.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !place.isEmpty else { return }
        isSaving = true
        defer { isSaving = false }
        do {
            let result = try await api.addEvIgnoredLocation(siteID: siteID, location: place, label: place)
            if let list = result.ignoredLocations { ignoredLocations = list }
            if let forecast = result.forecast { await coordinator.applyEvCalendarForecast(forecast) }
            newIgnoredPlace = ""
        } catch {
            errorMessage = EvCalendarSyncStatusPresentation.formatError(
                error, fallback: "Could not add ignored place."
            )
        }
    }

    private func removeIgnoredLocation(_ id: Int) async {
        guard let api = coordinator.evCalendarAPI else { return }
        do {
            let result = try await api.removeEvIgnoredLocation(siteID: siteID, ignoredID: id)
            if let list = result.ignoredLocations { ignoredLocations = list }
            if let forecast = result.forecast { await coordinator.applyEvCalendarForecast(forecast) }
        } catch {
            errorMessage = EvCalendarSyncStatusPresentation.formatError(
                error, fallback: "Could not remove ignored place."
            )
        }
    }
}
