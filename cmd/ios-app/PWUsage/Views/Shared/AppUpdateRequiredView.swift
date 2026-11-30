import PWUsageCore
import SwiftUI

struct AppUpdateRequiredView: View {
    let requirement: AppUpdateRequirement
    let onCheckAgain: () async -> Void

    @Environment(\.openURL) private var openURL
    @State private var isChecking = false

    private var explanation: String {
        if let message = requirement.message?.trimmingCharacters(in: .whitespacesAndNewlines), !message.isEmpty {
            return message
        }
        return "A newer version of PWUsage is required to continue."
    }

    private var updateURL: URL? {
        requirement.storeURL ?? AppUpdateRequirement.fallback.storeURL
    }

    var body: some View {
        VStack(spacing: 18) {
            Image(systemName: "arrow.down.app")
                .font(.system(size: 42))
                .foregroundStyle(Color.emphasis)
                .accessibilityHidden(true)

            Text("Update PWUsage")
                .font(.title2.bold())
                .multilineTextAlignment(.center)
                .accessibilityAddTraits(.isHeader)

            Text(explanation)
                .font(.body)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)

            if !requirement.minVersion.isEmpty {
                Text("Version \(requirement.minVersion) or newer required")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }

            actionButtons
        }
        .padding(32)
        .frame(maxWidth: 500)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(SectionTheme.groupedBackground)
    }

    @ViewBuilder
    private var actionButtons: some View {
        VStack(spacing: 12) {
            if let updateURL {
                Button("Update") {
                    openURL(updateURL)
                }
                .emphasisProminentButton()
            }

            if isChecking {
                ProgressView()
                    .accessibilityLabel("Checking for updates")
            } else {
                Button("Check Again") {
                    isChecking = true
                    Task {
                        defer { isChecking = false }
                        await onCheckAgain()
                    }
                }
                .buttonStyle(.bordered)
            }
        }
        .padding(.top, 4)
    }
}

#Preview("Update Required") {
    AppUpdateRequiredView(
        requirement: AppUpdateRequirement(
            minVersion: "1.2.0+5",
            storeURL: URL(string: "https://testflight.apple.com"),
            message: "Update PWUsage to continue."
        ),
        onCheckAgain: {}
    )
}
