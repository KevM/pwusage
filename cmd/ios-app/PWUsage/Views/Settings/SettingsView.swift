import PWUsageCore
import SwiftUI

/// The Settings tab: site, Rate Plans, Solar System, Trmnl, Connections, About, and Sign Out
/// (Exit Demo in the demo).
/// It has no stack of its own; the tab's `NavigationStack` hosts the pushes.
struct SettingsView: View {
    let site: MobileSite
    @ObservedObject var coordinator: DashboardCoordinator
    let onChooseSite: () -> Void
    let onSignOut: () -> Void
    /// Set in the demo, where it replaces Sign Out. Nothing is lost by leaving,
    /// so it asks no confirmation.
    var onExitDemo: (() -> Void)?
    /// The site's onboarding status from the server; nil without solar history.
    var siteHistory: SiteHistoryStatus?
    var siteHistoryDebug: SiteHistoryDebugActions?
    var onLocationSaved: () -> Void = {}
    /// Saves the site's billing day.
    var onSaveBillingDay: (Int) async throws -> Void = { _ in }
    var onRevealSeen: () -> Void = {}
    /// Solar System appeared (`true`) or went away (`false`).
    var onWatchingSolarSystem: (Bool) -> Void = { _ in }
    /// The user-started load of older solar history; nil in the demo and without available history.
    var deepHistory: SiteDeepHistoryModel?
    /// On-device solar health model for the demo.
    var solarHealth: SolarHealthModel?
    /// Where the Trmnl screen reads from; nil hides the row (for example in isolated previews).
    var trmnl: TrmnlSettingsAccess?
    /// Where the Connections screen reads from; nil hides the row (the demo, isolated previews).
    var connections: ConnectionsSettingsAccess?

    @State private var isConfirmingSignOut = false
    /// Loaded when Settings opens, for the row's device count, and handed to the Trmnl screen.
    @State private var trmnlModel: TrmnlSettingsModel?
    /// Whether the owner edited the solar system; read again on return from the Solar System screen.
    @State private var hasManualLayout = false

    var body: some View {
        List {
            Section("Site") {
                Button(action: onChooseSite) {
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(site.name).font(.body.weight(.semibold)).foregroundStyle(.primary)
                            Text(site.utility).font(.footnote).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 4)
                        Image(systemName: "chevron.right")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.tertiary)
                            .accessibilityHidden(true)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .combine)
                .accessibilityHint("Choose a different site")
            }
            Section {
                NavigationLink(value: SettingsDestination.billingDay) {
                    LabeledContent {
                        Text(BillingDayPresentation.rowValue(day: site.billingDay))
                    } label: {
                        Label(BillingDayPresentation.settingTitle, systemImage: "calendar")
                    }
                }
                .accessibilityIdentifier("settings.billing-day")
                NavigationLink(value: SettingsDestination.ratePlans) {
                    Label("Rate Plans", systemImage: "list.bullet.rectangle")
                }
                NavigationLink(value: SettingsDestination.solarSystem(.root())) {
                    LabeledContent {
                        HStack(spacing: 6) {
                            if solarHealth?.hasUnreadFinding == true || coordinator.hasUnreadSolarAnalysisFinding {
                                Circle()
                                    .fill(Color.emphasis)
                                    .frame(width: 8, height: 8)
                                    .accessibilityLabel("New finding")
                            }
                            if siteHistory != nil || hasManualLayout {
                                Text(SiteHistoryPresentation(
                                    status: siteHistory, now: .now, hasManualLayout: hasManualLayout).rowValue)
                            }
                        }
                    } label: {
                        Label("Solar System", systemImage: "sun.max")
                    }
                }
                .accessibilityIdentifier("settings.solar-system")
                if trmnl != nil {
                    NavigationLink(value: SettingsDestination.trmnl) {
                        LabeledContent {
                            if let count = trmnlModel?.connectedDeviceCount {
                                Text(TrmnlPresentation.deviceCountLabel(count))
                            }
                        } label: {
                            Label(TrmnlPresentation.title, systemImage: "rectangle.on.rectangle")
                        }
                    }
                    .accessibilityIdentifier("settings.trmnl")
                }
                if connections != nil {
                    NavigationLink(value: SettingsDestination.connections) {
                        Label(ConnectionsPresentation.title, systemImage: "link")
                    }
                    .accessibilityIdentifier("settings.connections")
                }
                if coordinator.evCalendarAPI != nil {
                    NavigationLink(value: SettingsDestination.evCalendars) {
                        Label("EV Calendars", systemImage: "calendar.badge.clock")
                    }
                    .accessibilityIdentifier("settings.ev-calendars")
                }
                NavigationLink(value: SettingsDestination.about) {
                    Label("About", systemImage: "info.circle")
                }
            }
            if let onExitDemo {
                Section {
                    Button("Exit Demo", action: onExitDemo)
                }
            } else {
                signOutSection
            }
        }
        .navigationTitle("Settings")
        .inlineNavigationTitle()
        .task(id: site.id) { await loadTrmnlDevices() }
        .task(id: site.id) { await coordinator.refreshSolarAnalysis() }
        .onAppear { Task { hasManualLayout = await coordinator.manualLayoutRecord()?.manualLayout != nil } }
        .navigationDestination(for: SettingsDestination.self) { destination in
            switch destination {
            case .ratePlans:
                TariffSheet(
                    site: site,
                    actions: .live(coordinator)
                )
                .id(site.id)
            case .solarSystem(.root(let startsAtLocation)):
                SolarSystemView(
                    coordinator: coordinator, site: site, status: siteHistory, debugActions: siteHistoryDebug,
                    startsAtLocation: startsAtLocation, onLocationSaved: onLocationSaved,
                    onRevealSeen: onRevealSeen, onWatchingChanged: onWatchingSolarSystem,
                    deepHistory: deepHistory, solarHealth: solarHealth)
            case .billingDay:
                BillingDaySettingsView(site: site, save: onSaveBillingDay)
                    .id(site.id)
            case .trmnl:
                if trmnl != nil, let trmnlModel {
                    TrmnlSettingsView(model: trmnlModel)
                        .id(site.id)
                }
            case .connections:
                if let connections {
                    ConnectionsSettingsView(siteID: site.id, access: connections)
                        .id(site.id)
                }
            case .evCalendars:
                EvCalendarSettingsView(coordinator: coordinator, siteID: site.id)
                    .id(site.id)
            case .about:
                AboutSheet()
            }
        }
    }

    /// Counts the site's Trmnl devices for the row. Only devices: the previews wait for the Trmnl screen.
    private func loadTrmnlDevices() async {
        guard let trmnl else { return }
        let model = TrmnlSettingsModel(siteID: site.id, api: trmnl.api)
        trmnlModel = model
        await model.reloadDevices()
    }

    private var signOutSection: some View {
        Section {
            Button("Sign Out", role: .destructive) { isConfirmingSignOut = true }
                .confirmationDialog("Sign out of pwusage?", isPresented: $isConfirmingSignOut,
                                    titleVisibility: .visible) {
                    Button("Sign Out", role: .destructive, action: onSignOut)
                    Button("Cancel", role: .cancel) {}
                }
        }
    }
}

enum SolarSystemDestination: Hashable {
    /// `startsAtLocation` opens straight into the home location step.
    case root(startsAtLocation: Bool = false)
}

enum SettingsDestination: Hashable {
    case ratePlans
    case billingDay
    case solarSystem(SolarSystemDestination = .root())
    case trmnl
    case connections
    case evCalendars
    case about
}

#if DEBUG
    #Preview("Settings") {
        NavigationStack {
            SettingsView(
                site: MobileSite(id: "preview-home", name: "Cedar House", utility: "Demo utility"),
                coordinator: DashboardCoordinator(siteID: "preview-home",
                                                  api: DashboardPreviewAPI(mode: .normal),
                                                  timerInterval: nil),
                onChooseSite: {},
                onSignOut: {}
            )
        }
    }
#endif
