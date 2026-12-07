import Foundation

enum BatteryHoldFailure: Equatable {
    case reserveSyncPending, needsReauthentication, needsChoice, noStateOfCharge, noActiveHold, unavailable

    var message: String {
        switch self {
        case .reserveSyncPending:
            return String(
                localized: "batterySaver.failure.reserveSyncPending",
                defaultValue: """
                Tesla is still reporting the reserve from the last Battery Saver. \
                Wait a moment, then try starting again.
                """)
        case .needsReauthentication:
            return String(
                localized: "batterySaver.failure.needsReauthentication",
                defaultValue: """
                Battery control needs Tesla’s Energy Product Commands permission. \
                Reconnect your Tesla account to grant access.
                """)
        case .needsChoice:
            return String(
                localized: "batterySaver.failure.needsChoice",
                defaultValue: """
                The battery charge changed. Choose an 80% or 100% reserve, then confirm again.
                """)
        case .noStateOfCharge:
            return String(
                localized: "batterySaver.failure.noStateOfCharge",
                defaultValue: """
                Tesla did not return a battery charge reading. \
                Refresh battery data and try again.
                """)
        case .noActiveHold:
            return String(localized: "batterySaver.failure.noActiveHold",
                          defaultValue: "Battery Saver is already off. Refresh to see the current battery status.")
        case .unavailable:
            return String(
                localized: "batterySaver.failure.unavailable",
                defaultValue: """
                Battery Saver status could not be confirmed. \
                Check your connection and refresh before trying again.
                """)
        }
    }
}
