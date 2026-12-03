import Foundation

/// The version a tester reads off the About page: the marketing version with the build number
/// appended, such as `1.0.0.14`.
///
/// App Store Connect accepts at most three integers in `CFBundleShortVersionString`, so the
/// four-part form is composed for display rather than stored. TestFlight's own listing is
/// `1.0.0 (14)`, and both halves come from the shipped Info.plist, so this always names the
/// binary that is running.
struct AppVersion: Equatable {
    private let marketingVersion: String?
    private let buildNumber: String?

    init(info: [String: Any]? = Bundle.main.infoDictionary) {
        marketingVersion = Self.value(for: "CFBundleShortVersionString", in: info)
        buildNumber = Self.value(for: "CFBundleVersion", in: info)
    }

    /// `nil` when the bundle declares neither value, so the page can omit the row.
    var displayString: String? {
        let parts = [marketingVersion, buildNumber].compactMap(\.self)
        return parts.isEmpty ? nil : parts.joined(separator: ".")
    }

    private static func value(for key: String, in info: [String: Any]?) -> String? {
        guard let raw = info?[key] as? String else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}
