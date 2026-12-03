import PWUsageCore
import SwiftUI

/// The About page. Pushed from Settings, so it has no stack or Done button of
/// its own; the host supplies those.
struct AboutSheet: View {
    /// The solar forecast's weather source, credited here; Smart Shift and Bill credit it where
    /// its data appears.
    static let forecastSource = OpenMeteoProvider.sourceDescriptor

    var version = AppVersion()

    var body: some View {
        List {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    Text("pwusage")
                        .font(.title2.weight(.bold))
                    Text("Your home energy, Powerwall, and electricity costs at a glance.")
                        .foregroundStyle(.secondary)
                }
                .padding(.vertical, 8)
                if let displayVersion = version.displayString {
                    LabeledContent("Version", value: displayVersion)
                        .textSelection(.enabled)
                }
            }
            Section {
                Link(destination: AppConfiguration.defaultAPIOrigin.appendingPathComponent("support")) {
                    Label("Support", systemImage: "questionmark.circle")
                }
                Link(destination: AppConfiguration.defaultAPIOrigin.appendingPathComponent("privacy")) {
                    Label("Privacy Policy", systemImage: "hand.raised")
                }
            }
            Section("Data Sources") {
                if let url = Self.forecastSource.attributionURL {
                    Link("Solar forecasts and weather history by Open-Meteo.", destination: url)
                } else {
                    Text("Solar forecasts and weather history by Open-Meteo.")
                }
            }
        }
        .navigationTitle("About")
        .inlineNavigationTitle()
    }
}

#Preview {
    NavigationStack { AboutSheet() }
}
