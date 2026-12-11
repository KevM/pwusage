import Foundation
import PWUsageCore

/// What the screen watches to ask for a new plan once one has run out: when the next one will, or that one
/// already has. Equal across redraws until something changes, so a redraw doesn't restart the wait. A screen
/// that isn't the selected tab watches nothing.
struct SmartShiftExpiryWatch: Equatable {
    let next: Date?
    let expired: Date?

    init(state: EvForecastState, isSelected: Bool, now: Date) {
        next = isSelected ? state.nextPlanExpiry(now: now) : nil
        expired = isSelected ? state.latestExpiredPlan(now: now) : nil
    }
}
