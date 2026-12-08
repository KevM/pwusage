import Foundation
import PWUsageCore

/// User-facing copy for the Payback section. Pure formatting; views render what these return.
enum PaybackPresentation {
    private static func neverText(locale: Locale = .current) -> String {
        let years = PaybackCalculator.horizonYears
        return String(localized: "bill.payback.neverText",
                      defaultValue: """
                      not within \(years, format: .number.grouping(.never).precision(.fractionLength(0))) years
                      """,
                      locale: locale)
    }

    private static var usageLine: String {
        String(localized: "bill.payback.usageLine", defaultValue: "Your usage stays like the last 12 months")
    }

    /// Headline for the combined payback, or the single component, e.g. `"Paid back about $9,050 of $26,250"`.
    /// Reads only the numbers, so the placeholder component on a combined payback does not matter.
    static func headline(
        _ payback: ComponentPayback,
        currency: String,
        locale: Locale = .current
    ) -> String {
        let paid = SavingsPresentation.aboutAmount(max(0, payback.paidToDate), currency: currency, locale: locale)
        let cost = plainCurrency(payback.netCost, currency: currency, locale: locale)
        return String(localized: "bill.payback.headline",
                      defaultValue: "Paid back \(paid) of \(cost)", locale: locale)
    }

    /// The date line under the headline, e.g. `"Paid off around summer 2035"`. Nil when there is no cost.
    static func breakEvenLine(_ breakEven: BreakEven, timeZone: TimeZone) -> String? {
        switch breakEven {
        case let .paidOff(month), let .projected(month):
            let season = seasonText(month: month, timeZone: timeZone)
            return String(localized: "bill.payback.breakEvenLine.paidOffAround",
                          defaultValue: "Paid off around \(season)")
        case .notWithinHorizon:
            let years = PaybackCalculator.horizonYears
            return String(
                localized: "bill.payback.breakEvenLine.notWithinHorizon",
                defaultValue: """
                Not within \(years, format: .number.grouping(.never).precision(.fractionLength(0))) years
                """)
        case let .needsFullYear(countedDays):
            let minimum = PaybackCalculator.minimumCountedDays
            return String(
                localized: "bill.payback.breakEvenLine.needsFullYear",
                defaultValue: """
                We’ll estimate when it pays for itself once a full year of savings is counted \
                (\(countedDays, format: .number.grouping(.never).precision(.fractionLength(0))) of \
                \(minimum, format: .number.grouping(.never).precision(.fractionLength(0))) days so far).
                """)
        case .noCost:
            return nil
        }
    }

    /// One component row: its title, its paid-of-cost amount and, when known, its break-even phrase.
    struct ComponentLines: Equatable {
        let title: String
        let amount: String
        let when: String?
    }

    static func componentLines(
        _ payback: ComponentPayback,
        currency: String,
        timeZone: TimeZone,
        locale: Locale = .current
    ) -> ComponentLines {
        let paid = SavingsPresentation.aboutAmount(max(0, payback.paidToDate), currency: currency, locale: locale)
        let cost = plainCurrency(payback.netCost, currency: currency, locale: locale)
        let title: String
        let amount: String
        switch payback.component {
        case .solar:
            title = String(localized: "shared.todayEnergy.tile.solar", defaultValue: "Solar", locale: locale)
            amount = String(localized: "bill.payback.componentAmount",
                            defaultValue: "\(paid) of \(cost)", locale: locale)
        case .powerwall:
            title = String(localized: "bill.payback.component.powerwall",
                           defaultValue: "Powerwall", locale: locale)
            let since = RatePlanTimelineFormatting.displayDate(payback.since)
            amount = String(localized: "bill.payback.componentAmountSince",
                            defaultValue: "\(paid) of \(cost), since \(since)", locale: locale)
        }
        return ComponentLines(
            title: title,
            amount: amount,
            when: componentWhen(payback.breakEven, timeZone: timeZone, locale: locale)
        )
    }

    /// The season and year a month falls in, e.g. `"spring 2031"`. December counts toward the next winter.
    static func seasonText(month: Date, timeZone: TimeZone, locale: Locale = .current) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let parts = calendar.dateComponents([.year, .month], from: month)
        let year = parts.year ?? 0
        let monthNumber = parts.month ?? 1
        return switch monthNumber {
        case 3 ... 5:
            String(localized: "bill.payback.season.spring",
                   defaultValue: "spring \(year, format: .number.grouping(.never).precision(.fractionLength(0)))",
                   locale: locale)
        case 6 ... 8:
            String(localized: "bill.payback.season.summer",
                   defaultValue: "summer \(year, format: .number.grouping(.never).precision(.fractionLength(0)))",
                   locale: locale)
        case 9 ... 11:
            String(localized: "bill.payback.season.fall",
                   defaultValue: "fall \(year, format: .number.grouping(.never).precision(.fractionLength(0)))",
                   locale: locale)
        case 12:
            String(localized: "bill.payback.season.winter",
                   defaultValue: """
                   winter \(year + 1, format: .number.grouping(.never).precision(.fractionLength(0)))
                   """,
                   locale: locale)
        default:
            String(localized: "bill.payback.season.winter",
                   defaultValue: "winter \(year, format: .number.grouping(.never).precision(.fractionLength(0)))",
                   locale: locale)
        }
    }

    /// Share of the net cost paid back, from 0 to 1. Zero when there is no cost to recover.
    static func progress(_ payback: ComponentPayback) -> Double {
        guard payback.netCost > 0 else { return 0 }
        return min(max(payback.paidToDate / payback.netCost, 0), 1)
    }

    /// Assumptions appear when the headline or any component is a projection (a projected month or
    /// "not within 30 years"), as mockup B shows. Held-back and settled-only states leave them out (mockups D and E).
    static func showsAssumptions(_ result: PaybackResult) -> Bool {
        let paybacks = (result.combined.map { [$0] } ?? []) + result.components
        return paybacks.contains { payback in
            switch payback.breakEven {
            case .projected, .notWithinHorizon: true
            case .paidOff, .needsFullYear, .noCost: false
            }
        }
    }

    /// The assumptions a projection rests on. The Powerwall line appears only when a Powerwall has a stream.
    static func assumptionLines(_ assumptions: PaybackAssumptions, hasPowerwall: Bool) -> [String] {
        var lines = [
            usageLine,
            rateLine(assumptions.rateGrowth),
            solarLine(assumptions.solarDecline, measured: assumptions.solarDeclineMeasured)
        ]
        if hasPowerwall {
            let fade = assumptions.batteryFadePerYear ?? PaybackCalculator.batteryFadePerYear
            lines.append(
                String(localized: "bill.payback.assumption.powerwallCapacityFalls",
                       defaultValue: """
                       Powerwall capacity falls about \
                       \(fade, format: .percent.precision(.fractionLength(0 ... 1))) a year, \
                       in line with Tesla’s warranty (70% after 10 years)
                       """))
        }
        return lines
    }

    /// Shown only when the Powerwall will not pay for itself within the horizon.
    static func powerwallNeverNote(_ result: PaybackResult) -> String? {
        guard let powerwall = result.components.first(where: { $0.component == .powerwall }),
              powerwall.breakEven == .notWithinHorizon else { return nil }
        let years = PaybackCalculator.horizonYears
        return String(localized: "bill.payback.powerwallNeverNote",
                      defaultValue: """
                      At its current pace, your Powerwall won’t pay for itself \
                      within \(years, format: .number.grouping(.never).precision(.fractionLength(0))) years. \
                      Under full net metering a battery adds little to savings.
                      """)
    }

    /// Explains when a system was installed before the earliest stored energy day.
    static func preHistoryNote(firstStoredDay: String?) -> String? {
        guard let firstStoredDay else { return nil }
        let date = RatePlanTimelineFormatting.displayDate(firstStoredDay)
        return String(localized: "bill.payback.preHistoryNote",
                      defaultValue: "Savings before \(date) aren’t in your history yet.")
    }

    // MARK: Helpers

    private static func componentWhen(_ breakEven: BreakEven, timeZone: TimeZone,
                                      locale: Locale = .current) -> String? {
        switch breakEven {
        case let .projected(month):
            let season = seasonText(month: month, timeZone: timeZone, locale: locale)
            return String(localized: "bill.payback.componentWhen.around",
                          defaultValue: "around \(season)", locale: locale)
        case let .paidOff(month):
            let season = seasonText(month: month, timeZone: timeZone, locale: locale)
            return String(localized: "bill.payback.componentWhen.paidOffAround",
                          defaultValue: "paid off around \(season)", locale: locale)
        case .notWithinHorizon:
            return neverText(locale: locale)
        case .needsFullYear, .noCost:
            return nil
        }
    }

    private static func rateLine(_ growth: RateGrowth) -> String {
        let annualRate = growth.annualRate
        guard growth.isMeasured, let since = growth.measuredSince else {
            return isZeroPercent(annualRate)
                ? String(localized: "bill.payback.assumption.ratesStayFlat",
                         defaultValue: "Rates stay flat")
                : String(
                    localized: "bill.payback.assumption.ratesRiseTypical",
                    defaultValue: """
                    Rates rise about \
                    \(annualRate, format: .percent.precision(.fractionLength(0 ... 1))) \
                    a year, a typical pace
                    """)
        }
        let year = String(since.prefix(4))
        if isZeroPercent(annualRate) {
            return String(localized: "bill.payback.assumption.ratesStayFlatMeasured",
                          defaultValue: "Rates stay flat, in line with your rate plans since \(year)")
        }
        return String(
            localized: "bill.payback.assumption.ratesRiseMeasured",
            defaultValue: """
            Rates rise about \
            \(annualRate, format: .percent.precision(.fractionLength(0 ... 1))) \
            a year, the pace of your rate plans since \(year)
            """)
    }

    private static func solarLine(_ decline: Double, measured: Bool) -> String {
        if isZeroPercent(decline) {
            return measured
                ? String(localized: "bill.payback.assumption.solarOutputSteadyMeasured",
                         defaultValue: "Solar output stays steady, as Panel Health measured")
                : String(localized: "bill.payback.assumption.solarOutputSteady",
                         defaultValue: "Solar output stays steady")
        }
        guard measured else {
            return String(
                localized: "bill.payback.assumption.solarOutputFallsTypical",
                defaultValue: """
                Solar output falls about \
                \(decline, format: .percent.precision(.fractionLength(0 ... 1))) \
                a year, a typical rate
                """)
        }
        return String(
            localized: "bill.payback.assumption.solarOutputFallsMeasured",
            defaultValue: """
            Solar output falls about \
            \(decline, format: .percent.precision(.fractionLength(0 ... 1))) \
            a year, as Panel Health measured
            """)
    }

    /// Whether a fraction's displayed percent (one decimal at most) is zero, e.g. `0` and `0.0004`
    /// both read "0%"; a negative fraction never does — including `-0.0`, which the sign check
    /// excludes, matching the former formatted-string check (`"-0%"` was not `"0%"`).
    private static func isZeroPercent(_ fraction: Double) -> Bool {
        fraction.sign == .plus && (fraction * 1_000).rounded(.toNearestOrEven) == 0
    }

    private static func plainCurrency(_ value: Double, currency: String, locale: Locale) -> String {
        value.rounded().formatted(
            .currency(code: currency)
                .locale(locale)
                .precision(.fractionLength(0))
        )
    }
}
