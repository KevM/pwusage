import Foundation
import PWUsageCore

extension RatePlanHistoryPresentation {
    static func reviewHeading(historyStart: String) -> String {
        let month = monthYear(historyStart)
        return String(localized: "bill.ratePlan.history.reviewHeading",
                      defaultValue: "Your rate plans since \(month)")
    }

    static func teslaRange(from start: String) -> String {
        RatePlanTimelineFormatting.displayRange(from: start, to: nil)
    }

    /// The greyed Tesla row in review: the plan Tesla reports, from the day after the last span the
    /// guide fills. Absent without a Tesla plan name or a `fillThrough` (nothing marks where Tesla starts).
    static func teslaRow(history: RatePlanHistoryDTO, teslaPlanName: String?) -> TeslaRow? {
        guard let teslaPlanName, !teslaPlanName.isEmpty,
              let fillThrough = history.fillThrough,
              let last = RatePlanTimelineFormatting.parseYMD(fillThrough) else {
            return nil
        }
        // `parseYMD` is UTC midnight, so one day is exactly 86,400 seconds.
        let first = RatePlanTimelineFormatting.formatYMD(last.addingTimeInterval(86_400))
        return TeslaRow(name: teslaPlanName, range: teslaRange(from: first))
    }

    /// `Residential Rg 2 · Peak 8 AM – 8 PM` (the window when the span has one).
    static func spanTitle(_ span: RatePlanHistoryFlow.Span) -> String {
        let name = displayName(span.plan.name)
        guard let label = span.windowLabel,
              let window = span.plan.peakWindows.first(where: { $0.label == label }) else { return name }
        let hours = windowRow(window)
        return String(localized: "bill.ratePlan.history.planPeakTitle",
                      defaultValue: "\(name) · Peak \(hours)")
    }

    static func spanRange(_ span: RatePlanHistoryFlow.Span) -> String {
        RatePlanTimelineFormatting.displayRange(from: span.from, to: span.endDate)
    }
}
