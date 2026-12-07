import Foundation

/// What the Smart Shift tab's bottom accessory says while Battery Saver is on: the level it holds the battery at.
struct BatteryHoldAccessoryModel: Equatable {
    let title: String
    let accessibilityLabel: String

    init?(state: BatteryHoldState, now: Date) {
        guard state.statusIsCurrent(at: now), let hold = state.response?.hold else { return nil }
        title = String(localized: "batterySaver.accessory.title",
                       defaultValue: "Battery holding at \(hold.targetReserve, format: .number.grouping(.never))%")
        accessibilityLabel = String(localized: "batterySaver.accessory.accessibility",
                                    defaultValue: "\(title). Open Battery Saver.")
    }
}
