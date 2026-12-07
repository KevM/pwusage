import Foundation
import PWUsageCore

/// What to tell the user when the plan chosen in PWUsage differs from the plan last saved from
/// Tesla. It names when that Tesla plan was saved, so an old snapshot never reads as live.
struct TeslaDivergenceCopy: Equatable, Sendable {
    let title: String
    let detail: String

    init(sync: TeslaSyncDTO) {
        let saved = Self.parse(sync.latestUpdatedAt)
        let planName = sync.latestTariffName.flatMap { $0.isEmpty ? nil : "\"\($0)\"" }
        title = String(localized: "bill.divergence.title",
                       defaultValue: "PWUsage’s rate plan differs from Tesla’s")
        if let saved {
            // The day is user-facing copy, so it follows the current locale.
            let day = saved.formatted(.dateTime.month(.abbreviated).day().year())
            detail = planName.map { name in
                String(localized: "bill.divergence.detail.datedNamed",
                       defaultValue: """
                       PWUsage last saved \(name) from Tesla on \(day). \
                       Your Powerwall uses the plan in Tesla; PWUsage uses yours for bills and savings.
                       """)
            } ?? String(localized: "bill.divergence.detail.datedUnnamed",
                        defaultValue: """
                        PWUsage last saved its plan from Tesla on \(day). \
                        Your Powerwall uses the plan in Tesla; PWUsage uses yours for bills and savings.
                        """)
        } else {
            detail = planName.map { name in
                String(localized: "bill.divergence.detail.undatedNamed",
                       defaultValue: """
                       \(name) is the plan PWUsage last saved from Tesla. \
                       Your Powerwall uses the plan in Tesla; PWUsage uses yours for bills and savings.
                       """)
            } ?? String(localized: "bill.divergence.detail.undatedUnnamed",
                        defaultValue: """
                        Tesla’s plan is the plan PWUsage last saved from Tesla. \
                        Your Powerwall uses the plan in Tesla; PWUsage uses yours for bills and savings.
                        """)
        }
    }

    /// Syncing often changes nothing on screen, so say what it found.
    static func syncNotice(previousTeslaPlan: Int?, refreshed: SiteTariffsTimelineResponse) -> String {
        let hasActiveCustomPlan = refreshed.teslaSync.differsFromActiveManual
        if refreshed.teslaSync.latestTariffId != previousTeslaPlan {
            return hasActiveCustomPlan
                ? String(localized: "bill.divergence.syncNotice.savedCustomStays",
                         defaultValue: """
                         Saved Tesla's updated plan to your history. The plan you chose stays active.
                         """)
                : String(localized: "bill.divergence.syncNotice.saved",
                         defaultValue: "Tesla's updated plan was saved to your history.")
        }
        return hasActiveCustomPlan
            ? String(localized: "bill.divergence.syncNotice.unchangedCustomStays",
                     defaultValue: "Checked Tesla: its plan hasn't changed. The plan you chose stays active.")
            : String(localized: "bill.divergence.syncNotice.upToDate",
                     defaultValue: "Checked Tesla: your rate plan is up to date.")
    }

    private static func parse(_ value: String?) -> Date? {
        guard let value else { return nil }
        return (try? Date(value, strategy: .iso8601))
            ?? (try? Date(value, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)))
    }
}
