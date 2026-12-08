import PWUsageCore
import SwiftUI

struct EvCalendarSettingsView: View {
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
            addCalendarSection
            subscriptionsSection
            ignoredLocationsSection
        }
        .navigationTitle("EV Calendars")
        .inlineNavigationTitle()
        .toolbar {
            if !subscriptions.isEmpty {
                ToolbarItem(placement: .primaryAction) {
                    Button("Sync") { Task { await syncNow() } }
                        .disabled(isSaving)
                }
            }
        }
        .task(id: siteID) { await load() }
    }

    private var addCalendarSection: some View {
        Section("Add Calendar (.ics)") {
            TextField("Label (e.g. Personal, Work)", text: $labelInput)
            TextField("https://... or webcal://...", text: $urlInput)
                .keyboardType(.URL)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Toggle("Tagged events only", isOn: $taggedOnly)
            Stepper(value: $maxRoundTripMiles, in: 20 ... 1000, step: 20) {
                HStack {
                    Text("Max round trip")
                    Spacer()
                    Text("\(Int(maxRoundTripMiles)) mi")
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
            }
            Button("Add Calendar") {
                Task { await addSubscription() }
            }
            .disabled(isSaving || urlInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            if let errorMessage {
                Text(errorMessage)
                    .font(.footnote)
                    .foregroundStyle(.red)
            }
        }
    }

    private var subscriptionsSection: some View {
        Section("Linked Calendars") {
            if isLoading && subscriptions.isEmpty {
                ProgressView()
            } else if subscriptions.isEmpty {
                Text("No calendar feeds linked yet. Your secret .ics URL is stored encrypted and never shown again.")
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
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text(sub.label.isEmpty ? sub.urlHost : sub.label)
                        .font(.subheadline.weight(.semibold))
                    Text(sub.urlHost)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Toggle("", isOn: Binding(
                    get: { sub.taggedOnly },
                    set: { next in Task { await updateTaggedOnly(sub, taggedOnly: next) } }
                ))
                .labelsHidden()
                .accessibilityLabel("Tagged events only for \(sub.label)")
            }
            HStack {
                Text(sub.taggedOnly ? "Tagged events only" : "All events with a place")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
                Button("Remove", role: .destructive) {
                    Task { await deleteSubscription(sub) }
                }
                .font(.caption)
            }
        }
    }

    private var ignoredLocationsSection: some View {
        Section("Ignored Places") {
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
        }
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
            errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not load calendars."
        }
    }

    private func syncNow() async {
        isSaving = true
        defer { isSaving = false }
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
            errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not add calendar."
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
            errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not update calendar."
        }
    }

    private func deleteSubscription(_ sub: EvCalendarSubscription) async {
        guard let api = coordinator.evCalendarAPI else { return }
        do {
            subscriptions = try await api.deleteEvCalendarSubscription(siteID: siteID, subscriptionID: sub.id)
            await coordinator.refreshEvCalendarForecast(forceSync: false, bypassCooldown: true)
        } catch {
            errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not remove calendar."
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
            errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not add ignored place."
        }
    }

    private func removeIgnoredLocation(_ id: Int) async {
        guard let api = coordinator.evCalendarAPI else { return }
        do {
            let result = try await api.removeEvIgnoredLocation(siteID: siteID, ignoredID: id)
            if let list = result.ignoredLocations { ignoredLocations = list }
            if let forecast = result.forecast { await coordinator.applyEvCalendarForecast(forecast) }
        } catch {
            errorMessage = (error as? PWUsageAPIError)?.errorDescription ?? "Could not remove ignored place."
        }
    }
}
