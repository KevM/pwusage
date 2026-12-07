import Foundation
import PWUsageCore

/// Copy and formatting for a rate plan's fixed comparison plan rows. Voice follows
/// `docs/voice-and-terms.md`: "fixed comparison plan" for the comparison, "rate plan" for the real plan.
enum FixedComparisonPresentation {
    static var heading: String {
        String(localized: "bill.fixedComparison.heading", defaultValue: "Fixed comparison plan")
    }

    static var footer: String {
        String(localized: "bill.fixedComparison.footer",
               defaultValue: """
               Savings compare each plan with this fixed plan. \
               Changing it never changes the plan for your energy.
               """)
    }

    static var noComparison: String {
        String(localized: "bill.fixedComparison.noComparison", defaultValue: "No fixed comparison yet")
    }

    static var estimatedBadge: String {
        String(localized: "bill.fixedComparison.estimatedBadge", defaultValue: "Estimated")
    }

    static var changeTitle: String {
        String(localized: "bill.changeTitle", defaultValue: "Change")
    }

    static var enterRatesTitle: String {
        String(localized: "bill.fixedComparison.enterRatesTitle", defaultValue: "Enter rates myself")
    }

    static var pickerTitle: String {
        String(localized: "bill.fixedComparison.pickerTitle", defaultValue: "Fixed Comparison Plan")
    }

    static var pickerFooter: String {
        String(localized: "bill.fixedComparison.pickerFooter",
               defaultValue: "Estimated from public utility rates in the OpenEI Utility Rate Database.")
    }

    static var loadingPlans: String {
        String(localized: "bill.fixedComparison.loadingPlans", defaultValue: "Loading plans…")
    }

    static var useRatesTitle: String {
        String(localized: "bill.fixedComparison.useRatesTitle", defaultValue: "Use")
    }

    /// The plan's name, or `No fixed comparison yet` for a gap.
    static func title(_ row: FixedComparisonRow) -> String {
        row.reference?.name ?? noComparison
    }

    /// `$0.16 / kWh` from the reference's first flat rate; nil for a gap.
    static func rate(_ row: FixedComparisonRow, currency: String) -> String? {
        guard let rate = row.reference?.seasons.first?.weekdayPeriods.first?.buyRate else { return nil }
        return rateText(rate, currency: currency)
    }

    static func rateText(_ rate: Double, currency: String) -> String {
        let formatted = RateFormatting.formatRate(rate, currency: currency)
        return String(localized: "bill.fixedComparison.ratePerKilowattHour",
                      defaultValue: "\(formatted) / kWh")
    }

    /// Only a stored, server-estimated reference is "Estimated"; a staged or owner-chosen one never is.
    static func isEstimated(_ row: FixedComparisonRow) -> Bool {
        row.reference?.source == .estimated
    }

    /// `$0.16 / kWh · Estimated`; nil for a gap.
    static func detail(_ row: FixedComparisonRow, currency: String) -> String? {
        guard let rate = rate(row, currency: currency) else { return nil }
        guard isEstimated(row) else { return rate }
        let badge = estimatedBadge
        return String(localized: "bill.fixedComparison.detail.estimated",
                      defaultValue: "\(rate) · \(badge)")
    }

    /// `Jan 2024 – Dec 2024`, the row's clipped dates.
    static func range(_ row: FixedComparisonRow) -> String {
        RatePlanTimelineFormatting.displayRange(from: row.from, to: row.to)
    }
}

extension FixedComparisonOption {
    func rateText(currency: String) -> String? {
        buyRate.map { FixedComparisonPresentation.rateText($0, currency: currency) }
    }
}
