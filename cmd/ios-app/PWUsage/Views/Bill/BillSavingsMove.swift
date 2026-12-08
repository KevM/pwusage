import Foundation
import PWUsageCore

/// One way to lower the bill: use energy in `destination` rather than `source`. Every view reads
/// this shape, so another kind of saving only needs a new `Role` and a way to build the move.
struct BillSavingsMove: Equatable {
    enum Role: Equatable {
        case pay, onlyEarn

        var caption: String {
            switch self {
            case .pay:
                String(localized: "bill.savingsMove.caption.pay", defaultValue: "you pay")
            case .onlyEarn:
                String(localized: "bill.savingsMove.caption.onlyEarn", defaultValue: "you'd only earn")
            }
        }
    }

    struct Side: Equatable {
        let periodName: String
        let rate: Double
        let role: Role

        var title: String { DashboardPresentation.tariffPeriodTitle(periodName) }
    }

    let source: Side
    let destination: Side
    let energyKwh: Double
    let savings: Double

    var headline: String {
        let destinationTitle = destination.title
        return String(localized: "bill.savingsMove.headline",
                      defaultValue: "Run heavy energy use in \(destinationTitle)")
    }

    var energyText: String { DashboardPresentation.energy(energyKwh) }

    func amount(currency: String, locale: Locale = .current) -> String {
        let value = DashboardPresentation.currency(savings, code: currency, locale: locale)
        return String(localized: "bill.savingsMove.amount", defaultValue: "about \(value)", locale: locale)
    }

    func rowHeadline(currency: String, locale: Locale = .current) -> String {
        let value = amount(currency: currency, locale: locale)
        return String(localized: "bill.savingsMove.rowHeadline",
                      defaultValue: "Could save \(value)", locale: locale)
    }

    func rateText(for side: Side, currency: String, locale: Locale = .current) -> String {
        DashboardPresentation.loadRateValue(side.rate, code: currency, locale: locale)
    }

    func accessibilityLabel(currency: String, locale: Locale = .current) -> String {
        let sourceRate = DashboardPresentation.loadRate(source.rate, code: currency, locale: locale)
        let destinationRate = DashboardPresentation.loadRate(destination.rate, code: currency, locale: locale)
        let energy = energyText
        let sourceTitle = source.title
        let sourceCaption = source.role.caption
        let destinationTitle = destination.title
        let destinationCaption = destination.role.caption
        return String(
            localized: "bill.savingsMove.accessibilityLabel",
            defaultValue: """
            Moving about \(energy) of use from \(sourceTitle), where \(sourceCaption) \(sourceRate), \
            to \(destinationTitle), where \(destinationCaption) \(destinationRate).
            """,
            locale: locale)
    }

    /// A gap's imports cost its buy rate; a cushion's spare kWh only earn its sell rate.
    static func make(from shift: BillOutlookShift) -> BillSavingsMove {
        BillSavingsMove(
            source: Side(periodName: shift.gap.periodName, rate: shift.gap.buyRate, role: .pay),
            destination: Side(periodName: shift.cushion.periodName, rate: abs(shift.cushion.sellRate),
                              role: .onlyEarn),
            energyKwh: shift.energyKwh,
            savings: shift.savings
        )
    }
}
