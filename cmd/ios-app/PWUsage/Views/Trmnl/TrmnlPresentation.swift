import Foundation
import PWUsageCore

/// Copy and links for the Trmnl screen in Settings. Voice follows `docs/voice-and-terms.md`.
/// Preview documents are web-owned server markup, not iOS chrome, and stay English pending web localization.
enum TrmnlPresentation {
    static var title: String {
        String(localized: "trmnl.title", defaultValue: "Trmnl")
    }

    static var previewHeader: String {
        String(localized: "trmnl.preview.header", defaultValue: "Your screen")
    }

    static var previewUnavailable: String {
        String(localized: "trmnl.preview.unavailable",
               defaultValue: "The preview is not available right now.")
    }

    static var previewAccessibilityLabel: String {
        String(localized: "trmnl.preview.accessibilityLabel",
               defaultValue: "Preview of your Trmnl screen")
    }

    static var fullScreenTitle: String {
        String(localized: "trmnl.preview.fullScreenTitle", defaultValue: "Full screen")
    }

    static var previousScreenTitle: String {
        String(localized: "trmnl.fullscreen.previousScreenTitle", defaultValue: "Previous screen")
    }

    static var nextScreenTitle: String {
        String(localized: "trmnl.fullscreen.nextScreenTitle", defaultValue: "Next screen")
    }

    static var closeFullScreenTitle: String {
        String(localized: "trmnl.fullscreen.closeFullScreenTitle", defaultValue: "Close full screen")
    }

    static var devicesFailure: String {
        String(localized: "trmnl.devices.loadFailure",
               defaultValue: "Your Trmnl devices could not be loaded.")
    }

    static var emptyTitle: String {
        String(localized: "trmnl.empty.title", defaultValue: "Show your energy on a Trmnl")
    }

    static var emptyMessage: String {
        String(localized: "trmnl.empty.message",
               defaultValue: "Add the pwusage plugin on trmnl.com. Your device appears here once it connects.")
    }

    static var addTitle: String {
        String(localized: "trmnl.add.title", defaultValue: "Add Trmnl")
    }

    static var addAnotherTitle: String {
        String(localized: "trmnl.add.anotherTitle", defaultValue: "Add another device")
    }

    static var savedTitle: String {
        String(localized: "trmnl.savedTitle", defaultValue: "Saved")
    }

    static var retryTitle: String {
        String(localized: "trmnl.retryTitle", defaultValue: "Try Again")
    }

    static var saveFailure: String {
        String(localized: "trmnl.save.failure",
               defaultValue: "Your changes could not be saved. Try again, or keep editing to retry.")
    }

    static var screensLoadFailure: String {
        String(localized: "trmnl.screens.loadFailure",
               defaultValue: "This device's screens could not be loaded.")
    }

    static var addScreenTitle: String {
        String(localized: "trmnl.screens.addTitle", defaultValue: "Add screen")
    }

    static var deleteScreenTitle: String {
        String(localized: "trmnl.screens.deleteTitle", defaultValue: "Delete screen")
    }

    static var moveEarlierTitle: String {
        String(localized: "trmnl.screens.moveEarlierTitle", defaultValue: "Move earlier")
    }

    static var moveLaterTitle: String {
        String(localized: "trmnl.screens.moveLaterTitle", defaultValue: "Move later")
    }

    static var liveStatsHeader: String {
        String(localized: "trmnl.screens.liveStatsHeader", defaultValue: "Live stats")
    }

    static var chartsHeader: String {
        String(localized: "trmnl.screens.chartsHeader", defaultValue: "Charts and tables")
    }

    static var screenHeader: String {
        String(localized: "trmnl.screens.screenHeader", defaultValue: "Screen")
    }

    static var openTitle: String {
        String(localized: "trmnl.openTitle", defaultValue: "Open in Trmnl")
    }

    static func screenCaption(index: Int, count: Int, isShowingNow: Bool) -> String {
        let position = index + 1
        return isShowingNow
            ? String(localized: "trmnl.screenCaption.showingNow",
                     defaultValue: """
                     Screen \(position, format: .number.grouping(.never)) of \
                     \(count, format: .number.grouping(.never)) · On the device now
                     """)
            : String(localized: "trmnl.screenCaption.plain",
                     defaultValue: """
                     Screen \(position, format: .number.grouping(.never)) of \
                     \(count, format: .number.grouping(.never))
                     """)
    }

    static func deleteConfirmation(screenName: String) -> String {
        String(localized: "trmnl.screens.deleteConfirmation",
               defaultValue: "Delete \(screenName)? This cannot be undone.")
    }

    static func addButtonTitle(deviceCount: Int) -> String {
        deviceCount == 0 ? addTitle : addAnotherTitle
    }

    static func deviceCountLabel(_ count: Int) -> String {
        String(localized: "trmnl.deviceCountLabel",
               defaultValue: "\(count, format: .number.grouping(.never)) devices")
    }

    static func name(for device: TrmnlDevice) -> String {
        let shortID = String(device.uuid.prefix(8))
        return String(localized: "trmnl.device.name", defaultValue: "Device \(shortID)")
    }

    /// Under a preview: which device it is, and which of its screens when it rotates through several.
    static func caption(for device: TrmnlDevice) -> String {
        let screen = device.screen
        guard screen.count > 1 else { return name(for: device) }
        let deviceName = name(for: device)
        let position = screen.index + 1
        return String(localized: "trmnl.caption.withScreen",
                      defaultValue: """
                      \(deviceName) · Screen \(position, format: .number.grouping(.never)) of \
                      \(screen.count, format: .number.grouping(.never))
                      """)
    }

    /// The day the device connected, read in UTC like the web app so both name the same day.
    static func connectedLabel(for device: TrmnlDevice, locale: Locale = .current) -> String? {
        guard let date = device.connectedAt else { return nil }
        let style = Date.FormatStyle(locale: locale, timeZone: .gmt).month(.abbreviated).day().year()
        let formatted = date.formatted(style)
        return String(localized: "trmnl.device.connectedLabel",
                      defaultValue: "Connected \(formatted)", locale: locale)
    }

    static var addURL: URL {
        trmnlURL(path: "/plugin_settings/new", query: [URLQueryItem(name: "keyname", value: "powerwall_energy_usage")])
    }

    static func openURL(for device: TrmnlDevice) -> URL {
        trmnlURL(path: "/plugin_settings/\(device.pluginSettingId)/edit")
    }

    private static func trmnlURL(path: String, query: [URLQueryItem] = []) -> URL {
        var components = URLComponents()
        components.scheme = "https"
        components.host = "trmnl.com"
        components.path = path
        components.queryItems = query.isEmpty ? nil : query
        guard let url = components.url else { preconditionFailure("The Trmnl URL is built from valid parts") }
        return url
    }
}
