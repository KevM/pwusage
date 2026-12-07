import Foundation

/// The words and choices around a site's billing day. Wording follows `docs/voice-and-terms.md`.
enum BillingDayPresentation {
    static let days = Array(MobileBillingDay.validDays)

    static var settingTitle: String {
        String(localized: "bill.billingDay.settingTitle", defaultValue: "Bill start day")
    }

    static var footer: String {
        String(localized: "bill.billingDay.footer",
               defaultValue: """
               Your bill starts on this day each month. \
               In months with fewer days, it starts on the last day of the month.
               """)
    }

    static var promptTitle: String {
        String(localized: "bill.billingDay.promptTitle", defaultValue: "Which day does your bill start?")
    }

    static var promptMessage: String {
        String(localized: "bill.billingDay.promptMessage",
               defaultValue: """
               Your estimated bill and savings follow your billing cycle. \
               You can find the start day under billing period on your utility bill.
               """)
    }

    static var savingTitle: String {
        String(localized: "bill.billingDay.savingTitle", defaultValue: "Saving…")
    }

    static var saveFailure: String {
        String(localized: "bill.billingDay.saveFailure",
               defaultValue: "The day was not saved. Check your connection and try again.")
    }

    static func rowValue(day: Int) -> String {
        String(localized: "bill.billingDay.rowValue",
               defaultValue: "Day \(day, format: .number.grouping(.never).precision(.fractionLength(0)))")
    }
}
