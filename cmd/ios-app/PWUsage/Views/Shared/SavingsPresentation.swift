import Foundation
import PWUsageCore

/// Pure formatting helpers for Savings Phase 2 UI copy and fixed rate plan drafts.
enum SavingsPresentation {
    /// Whole-dollar currency string with `about`, e.g. `"about $142"`.
    static func aboutAmount(
        _ amount: Double,
        currency: String,
        locale: Locale = .current
    ) -> String {
        let formatted = roundedCurrency(abs(amount), currency: currency, locale: locale)
        return String(localized: "bill.savings.aboutAmount",
                      defaultValue: "about \(formatted)", locale: locale)
    }

    /// Headline for the current billing cycle card, e.g. `"Your system saved about $142 this cycle"`.
    static func cycleHeadline(
        _ figures: SavingsFigures,
        currency: String,
        locale: Locale = .current
    ) -> String {
        let amount = aboutAmount(figures.total, currency: currency, locale: locale)
        return figures.total >= 0
            ? String(localized: "bill.savings.cycleHeadline.saved",
                     defaultValue: "Your system saved \(amount) this cycle", locale: locale)
            : String(localized: "bill.savings.cycleHeadline.cost",
                     defaultValue: "Your system cost \(amount) this cycle", locale: locale)
    }

    /// Headline for multi-cycle periods (Past Year / Lifetime), e.g. `"Your system saved about $1,680"`.
    static func periodHeadline(
        _ figures: SavingsFigures,
        currency: String,
        locale: Locale = .current
    ) -> String {
        let amount = aboutAmount(figures.total, currency: currency, locale: locale)
        return figures.total >= 0
            ? String(localized: "bill.savings.periodHeadline.saved",
                     defaultValue: "Your system saved \(amount)", locale: locale)
            : String(localized: "bill.savings.periodHeadline.cost",
                     defaultValue: "Your system cost \(amount)", locale: locale)
    }

    /// Whole-dollar currency string with `about`, preserving negative signs (e.g. `"about -$40"`).
    static func signedAboutAmount(
        _ amount: Double,
        currency: String,
        locale: Locale = .current
    ) -> String {
        let rounded = amount.rounded()
        let normalized = rounded == 0 ? 0 : rounded
        let formatted = roundedCurrency(normalized, currency: currency, locale: locale)
        return String(localized: "bill.savings.aboutAmount",
                      defaultValue: "about \(formatted)", locale: locale)
    }

    /// Whole-dollar currency for an already sign-preprocessed amount.
    private static func roundedCurrency(_ amount: Double, currency: String, locale: Locale) -> String {
        // Pre-rounded half away from zero, as this always rounded before formatting;
        // FormatStyle alone rounds half to even.
        amount.rounded().formatted(
            .currency(code: currency).locale(locale).precision(.fractionLength(0)))
    }

    /// Breakdown line for solar and Powerwall + rate plan components.
    static func breakdownLine(
        _ figures: SavingsFigures,
        currency: String,
        locale: Locale = .current
    ) -> String {
        let solar = signedAboutAmount(figures.solar, currency: currency, locale: locale)
        let tou = signedAboutAmount(figures.powerwallAndRatePlan, currency: currency, locale: locale)
        return String(localized: "bill.savings.breakdownLine",
                      defaultValue: "Solar \(solar) · Powerwall and your rate plan \(tou)", locale: locale)
    }

    /// Fixed-rate comparison line showing what the system would have saved/cost on the fixed rate plan.
    static func fixedRateComparisonLine(
        _ figures: SavingsFigures,
        currency: String,
        locale: Locale = .current
    ) -> String {
        let amount = aboutAmount(figures.fixedRateSystem, currency: currency, locale: locale)
        return figures.fixedRateSystem >= 0
            ? String(localized: "bill.savings.fixedRateComparisonLine.saved",
                     defaultValue: "On a fixed rate plan, your system would have saved \(amount)",
                     locale: locale)
            : String(localized: "bill.savings.fixedRateComparisonLine.cost",
                     defaultValue: "On a fixed rate plan, your system would have cost \(amount)",
                     locale: locale)
    }

    /// Day coverage disclosure line, e.g. `"Based on 2,914 of 2,950 days"`.
    static func coverageLine(
        _ figures: SavingsFigures,
        locale: Locale = .current
    ) -> String {
        String(localized: "bill.savings.coverageLine",
               defaultValue: """
               Based on \(figures.daysWithData, format: .number.locale(locale)) of \
               \(figures.daysInPeriod, format: .number.locale(locale)) days
               """,
               locale: locale)
    }

    /// Share of counted days priced on estimated rates, e.g. `"About 40% of these days use estimated rates"`.
    /// Shares under 1% read `"Some of these days use estimated rates"`; no estimated days gives nil.
    static func estimatedShareLine(_ figures: SavingsFigures) -> String? {
        guard figures.estimatedDays > 0, figures.daysWithData > 0 else { return nil }
        let share = Double(figures.estimatedDays) * 100 / Double(figures.daysWithData)
        guard share >= 1 else {
            return String(localized: "bill.savings.estimatedShareLine.some",
                          defaultValue: "Some of these days use estimated rates")
        }
        let percent = Int(share.rounded())
        return String(localized: "bill.savings.estimatedShareLine.about",
                      defaultValue: """
                      About \(percent, format: .number.grouping(.never).precision(.fractionLength(0)))% \
                      of these days use estimated rates
                      """)
    }

    /// The one savings button that opens Rate Plans, where fixed comparison plans are added and changed.
    struct RatePlansEntry: Equatable, Sendable {
        let title: String
        /// Opens the editor straight into adding the first plan.
        let startsAdding: Bool
    }

    /// `hasRatePlans` is nil until the timeline loads: the button then names neither add nor edit and
    /// never opens straight into adding a plan.
    static func ratePlansEntry(hasRatePlans: Bool?) -> RatePlansEntry {
        switch hasRatePlans {
        case .none:
            RatePlansEntry(
                title: String(localized: "bill.savings.ratePlansEntry.title",
                              defaultValue: "Rate Plans"),
                startsAdding: false)
        case .some(true):
            RatePlansEntry(
                title: String(localized: "bill.savings.ratePlansEntry.editTitle",
                              defaultValue: "Edit Rate Plans"),
                startsAdding: false)
        case .some(false):
            RatePlansEntry(
                title: String(localized: "bill.savings.ratePlansEntry.addTitle",
                              defaultValue: "Add Rate Plans"),
                startsAdding: true)
        }
    }

    static var billSetupPrompt: String {
        String(localized: "bill.savings.billSetupPrompt",
               defaultValue: """
               Add your rate plans to see what your solar and Powerwall saved compared with a fixed plan.
               """)
    }

    static var solarSetupPrompt: String {
        String(localized: "bill.savings.solarSetupPrompt",
               defaultValue: """
               Add your rate plans to see how much your solar and Powerwall saved \
               over the past year and lifetime.
               """)
    }

    static func showsCard(_ figures: SavingsFigures) -> Bool {
        figures.daysWithData > 0 || !caveats(figures).isEmpty
    }

    static func caveats(_ figures: SavingsFigures) -> [SavingsCaveat] {
        var result: [SavingsCaveat] = []
        if let gap = figures.gap(.noFixedRatePlan) {
            let text: String
            if let start = gap.fixedRatePlanStart {
                let date = RatePlanTimelineFormatting.displayDate(start)
                text = String(localized: "bill.savings.caveat.fixedPlanStarts",
                              defaultValue: """
                              Your fixed comparison plan starts \(date), so earlier days aren’t counted.
                              """)
            } else {
                let ranges = dayRangesText(gap.ranges, days: gap.days)
                text = String(localized: "bill.savings.caveat.fixedPlanGap",
                              defaultValue: """
                              We don’t have your fixed comparison plan for \(ranges), \
                              so those days aren’t counted.
                              """)
            }
            result.append(SavingsCaveat(text: text, action: .openRatePlans(missingFixedComparison: gap.ranges)))
        }
        if let gap = figures.gap(.noRatePlan) {
            let ranges = dayRangesText(gap.ranges, days: gap.days)
            let text = String(localized: "bill.savings.caveat.ratePlanGap",
                              defaultValue: """
                              We don’t have your rate plan for \(ranges), so those days aren’t counted.
                              """)
            result.append(SavingsCaveat(text: text, action: .fixRatePlans))
        }
        return result
    }

    static func dayRangesText(_ ranges: [SavingsDayRange], days: Int) -> String {
        guard let first = ranges.first, let last = ranges.last else { return "" }
        if ranges.count >= 3 {
            let firstDay = RatePlanTimelineFormatting.displayDate(first.first)
            let lastDay = RatePlanTimelineFormatting.displayDate(last.last)
            return String(localized: "bill.savings.dayRanges.daysBetween",
                          defaultValue: """
                          \(days, format: .number.grouping(.never).precision(.fractionLength(0))) days between \
                          \(firstDay) and \(lastDay)
                          """)
        }
        if ranges.count == 2 {
            let firstRange = rangeText(ranges[0])
            let secondRange = rangeText(ranges[1])
            return String(localized: "bill.savings.dayRanges.twoRanges",
                          defaultValue: "\(firstRange) and \(secondRange)")
        }
        return rangeText(first)
    }

    private static func rangeText(_ range: SavingsDayRange) -> String {
        let end = RatePlanTimelineFormatting.displayDate(range.last)
        guard range.first != range.last else { return end }
        let start: String
        if range.first.prefix(4) == range.last.prefix(4),
           let date = RatePlanTimelineFormatting.parseYMD(range.first) {
            var style = Date.FormatStyle.dateTime.month(.abbreviated).day()
            style.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
            start = date.formatted(style)
        } else {
            start = RatePlanTimelineFormatting.displayDate(range.first)
        }
        return String(localized: "bill.savings.dayRanges.range",
                      defaultValue: "\(start) to \(end)")
    }
}

struct SavingsCaveat: Equatable, Sendable, Identifiable {
    enum Action: Equatable, Sendable {
        /// Opens Rate Plans, where the fixed comparison plans sit under each rate plan.
        case openRatePlans(missingFixedComparison: [SavingsDayRange])
        case fixRatePlans
    }

    let text: String
    let action: Action

    var actionTitle: String {
        switch action {
        case .openRatePlans: SavingsPresentation.ratePlansEntry(hasRatePlans: true).title
        case .fixRatePlans:
            String(localized: "bill.savings.caveat.fixRatePlansTitle", defaultValue: "Fix Rate Plans")
        }
    }

    var id: String {
        switch action {
        case .openRatePlans: "fixed"
        case .fixRatePlans: "ratePlan"
        }
    }
}

/// Builds the selection request for a single-rate-all-day fixed comparison plan.
enum FixedRatePlanDraft {
    static func formatRate(_ rate: Double, locale: Locale = .current) -> String {
        rate.formatted(.number.locale(locale).grouping(.never).precision(.fractionLength(0 ... 4)))
    }

    static func parseRate(_ raw: String, locale: Locale = .current) -> Double? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let value = try? Double(trimmed, format: .number.locale(locale)),
              value.isFinite,
              value >= 0 else { return nil }
        return value
    }

    /// A manual comparison for exactly `range`, as the guide and editor's locked-dates form send it.
    static func makeSelectionRequest(
        name: String,
        buyRate: Double,
        sellRate: Double,
        range: (from: String, to: String?)
    ) -> TariffSelectionRequest {
        TariffSelectionRequest(
            scope: .reference,
            candidate: .manual(
                name: normalizedName(name),
                seasons: makeSeasons(buyRate: buyRate, sellRate: sellRate)
            ),
            effectiveFrom: range.from,
            effectiveTo: range.to
        )
    }

    /// The name as saved: trimmed, `Fixed comparison plan` when blank. Deliberately not localized:
    /// it is stored as the plan's name on the server, so it must read the same in every locale.
    static func normalizedName(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? "Fixed comparison plan" : trimmed
    }

    private static func makeSeasons(
        buyRate: Double,
        sellRate: Double
    ) -> [TariffSeasonInput] {
        let window = TimePeriodWindowInput(
            touName: .offPeak,
            fromHour: 0,
            fromMinute: 0,
            toHour: 24,
            toMinute: 0,
            buyRate: buyRate,
            sellRate: sellRate
        )
        return [
            TariffSeasonInput(
                // Saved season name, like `normalizedName`: stays raw English in every locale.
                name: "All Year",
                fromMonth: 1,
                toMonth: 12,
                weekdayPeriods: [window],
                weekendPeriods: [window],
                fromDay: 1,
                toDay: 31
            )
        ]
    }
}
