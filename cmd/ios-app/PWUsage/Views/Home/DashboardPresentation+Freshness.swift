import Foundation
import PWUsageCore

/// Reading-age checks and the Home banners they drive.
extension DashboardPresentation {
    /// Home stays quiet for ordinary 15–30 minute summary lag. No shared timestamp
    /// implies that independently sampled power, charge, energy and bill are equally fresh.
    static func homeNeedsRefresh(
        _ sources: [Date?], energySources: [Date?] = [], awaitingEnergy: Bool = false, now: Date = .now
    ) -> Bool {
        let readings = sources + (awaitingEnergy ? energySources.filter { $0 != nil } : energySources)
        return readings.contains { isOverAnHourOld($0, now: now) }
    }

    private static func isOverAnHourOld(_ source: Date?, now: Date) -> Bool {
        guard let source else { return true }
        let age = now.timeIntervalSince(source)
        return age < 0 || age > 60 * 60
    }

    /// An import outcome matters only while energy is missing or over an hour old,
    /// so a repeated pull or a brief failure leaves recent readings unannotated.
    static func historyRefreshMessage(
        _ status: MobileHistoryRefreshStatus?,
        isUnavailable: Bool, energySources: [Date?], now: Date = .now
    ) -> String? {
        guard energySources.contains(where: { isOverAnHourOld($0, now: now) }) else { return nil }
        switch isUnavailable ? .failed : status {
        case .pending:
            return String(localized: "home.dashboard.historyRefresh.pending",
                          defaultValue: "Today’s energy is still updating.")
        case .failed:
            return String(localized: "home.dashboard.historyRefresh.failed",
                          defaultValue: "Today’s energy could not be refreshed. Pull down to try again.")
        case .throttled:
            return String(localized: "home.dashboard.historyRefresh.throttled",
                          defaultValue: "Today’s energy was checked recently. Try again in a moment.")
        default: return nil
        }
    }

    static func freshness(_ date: Date?, now: Date = .now, staleAfter: TimeInterval = 15 * 60) -> String {
        guard let date else {
            return String(localized: "home.dashboard.freshness.unavailable", defaultValue: "Source time unavailable")
        }
        let age = now.timeIntervalSince(date)
        guard age >= 0 else {
            return String(localized: "home.dashboard.freshness.future", defaultValue: "Source time is in the future")
        }
        let isStale = age > staleAfter
        let minutes = Int(age / 60)
        if minutes < 1 {
            return isStale
                ? String(localized: "home.dashboard.freshness.staleJustNow", defaultValue: "Stale · updated just now")
                : String(localized: "home.dashboard.freshness.updatedJustNow", defaultValue: "Updated just now")
        }
        if minutes < 60 {
            return isStale
                ? String(
                    localized: "home.dashboard.freshness.staleMinutesAgo",
                    defaultValue: "Stale · updated \(minutes, format: .number.precision(.fractionLength(0))) min ago")
                : String(localized: "home.dashboard.freshness.updatedMinutesAgo",
                         defaultValue: "Updated \(minutes, format: .number.precision(.fractionLength(0))) min ago")
        }
        let hours = minutes / 60
        if hours < 24 {
            return isStale
                ? String(localized: "home.dashboard.freshness.staleHoursAgo",
                         defaultValue: "Stale · updated \(hours, format: .number.precision(.fractionLength(0))) hr ago")
                : String(localized: "home.dashboard.freshness.updatedHoursAgo",
                         defaultValue: "Updated \(hours, format: .number.precision(.fractionLength(0))) hr ago")
        }
        let days = hours / 24
        return isStale
            ? String(localized: "home.dashboard.freshness.staleDaysAgo",
                     defaultValue: "Stale · updated \(days, format: .number.precision(.fractionLength(0))) days ago")
            : String(localized: "home.dashboard.freshness.updatedDaysAgo",
                     defaultValue: "Updated \(days, format: .number.precision(.fractionLength(0))) days ago")
    }

    /// The `freshness` phrases as lowercase sentence fragments, with their own keys, for callers
    /// that embed the phrase mid-sentence instead of lowercasing a resolved string.
    static func freshnessLowercaseFragment(
        _ date: Date?, now: Date = .now, staleAfter: TimeInterval = 15 * 60
    ) -> String {
        guard let date else {
            return String(localized: "home.dashboard.freshness.lower.unavailable",
                          defaultValue: "source time unavailable")
        }
        let age = now.timeIntervalSince(date)
        guard age >= 0 else {
            return String(localized: "home.dashboard.freshness.lower.future",
                          defaultValue: "source time is in the future")
        }
        let isStale = age > staleAfter
        let minutes = Int(age / 60)
        if minutes < 1 {
            return isStale
                ? String(localized: "home.dashboard.freshness.lower.staleJustNow",
                         defaultValue: "stale · updated just now")
                : String(localized: "home.dashboard.freshness.lower.updatedJustNow",
                         defaultValue: "updated just now")
        }
        if minutes < 60 {
            return lowerMinutesAgo(minutes, isStale: isStale)
        }
        let hours = minutes / 60
        if hours < 24 {
            return lowerHoursAgo(hours, isStale: isStale)
        }
        return lowerDaysAgo(hours / 24, isStale: isStale)
    }

    private static func lowerMinutesAgo(_ minutes: Int, isStale: Bool) -> String {
        let value = minutes
        return isStale
            ? String(localized: "home.dashboard.freshness.lower.staleMinutesAgo",
                     defaultValue: """
                     stale · updated \(value, format: .number.precision(.fractionLength(0))) min ago
                     """)
            : String(localized: "home.dashboard.freshness.lower.updatedMinutesAgo",
                     defaultValue: """
                     updated \(value, format: .number.precision(.fractionLength(0))) min ago
                     """)
    }

    private static func lowerHoursAgo(_ hours: Int, isStale: Bool) -> String {
        let value = hours
        return isStale
            ? String(localized: "home.dashboard.freshness.lower.staleHoursAgo",
                     defaultValue: """
                     stale · updated \(value, format: .number.precision(.fractionLength(0))) hr ago
                     """)
            : String(localized: "home.dashboard.freshness.lower.updatedHoursAgo",
                     defaultValue: """
                     updated \(value, format: .number.precision(.fractionLength(0))) hr ago
                     """)
    }

    private static func lowerDaysAgo(_ days: Int, isStale: Bool) -> String {
        let value = days
        return isStale
            ? String(localized: "home.dashboard.freshness.lower.staleDaysAgo",
                     defaultValue: """
                     stale · updated \(value, format: .number.precision(.fractionLength(0))) days ago
                     """)
            : String(localized: "home.dashboard.freshness.lower.updatedDaysAgo",
                     defaultValue: """
                     updated \(value, format: .number.precision(.fractionLength(0))) days ago
                     """)
    }

    static func liveFreshnessNotice(_ date: Date?, now: Date = .now) -> String? {
        guard let date else { return freshness(nil, now: now) }
        let age = now.timeIntervalSince(date)
        guard age < 0 || age > 15 * 60 else { return nil }
        return freshness(date, now: now)
    }

    static func date(_ date: Date, timeZoneIdentifier: String,
                     dateStyle: DateFormatter.Style = .medium,
                     timeStyle: DateFormatter.Style = .none) -> String {
        let formatter = DateFormatter()
        formatter.locale = .current
        formatter.timeZone = TimeZone(identifier: timeZoneIdentifier) ?? .current
        formatter.dateStyle = dateStyle
        formatter.timeStyle = timeStyle
        return formatter.string(from: date)
    }
}
