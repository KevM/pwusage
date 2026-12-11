import Foundation
import PWUsageCore

/// What the Smart Shift page says for one job, in plain words: when to start, what that saves and why.
/// It never shows kWh, per-kWh prices, cushions, banks or billing-cycle dates.
struct SmartShiftAnswer: Equatable {
    let headline: String
    var savings: String?
    var detail: String?
    var nextCharge: String?
    /// The title menu's second line; nil when there is no answer.
    var menuLine: String?

    static let cannotCompareHeadline = "Can't compare times right now"
    static let alreadyChargedHeadline = "Already charged"

    /// A saving smaller than this isn't worth stating.
    static let minimumSavings = 0.25

    static func blocked(_ detail: String) -> SmartShiftAnswer {
        SmartShiftAnswer(headline: cannotCompareHeadline, detail: detail)
    }

    static func saving(_ amount: Double, currencyCode: String, locale: Locale) -> String {
        "Save about \(DashboardPresentation.currency(amount, code: currencyCode, locale: locale))"
    }
}
