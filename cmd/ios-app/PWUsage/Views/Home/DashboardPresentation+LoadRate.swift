import Foundation
import PWUsageCore

/// The unit-less rate, for sentences that carry the per-kWh unit themselves.
extension DashboardPresentation {
    static func loadRateValue(_ amountPerKwh: Double?, code: String, locale: Locale = .current) -> String {
        guard let amountPerKwh else {
            return String(localized: "home.dashboard.unavailable", defaultValue: "Unavailable", locale: locale)
        }
        if code == "USD" {
            let cents = loadRateCents(amountPerKwh)
            if cents.usesTenths {
                return String(
                    localized: "home.dashboard.loadRateValue.centsTenths",
                    defaultValue: "\(cents.value, format: .number.precision(.fractionLength(0 ... 1)))¢",
                    locale: locale)
            }
            return String(
                localized: "home.dashboard.loadRateValue.centsWhole",
                defaultValue: "\(cents.value, format: .number.precision(.fractionLength(0)))¢",
                locale: locale)
        }
        return currency(amountPerKwh, code: code, locale: locale)
    }
}
