import Foundation
import PWUsageCore

/// Labels for where a plan came from, who chose it and who verified it. The three are separate:
/// a public plan an owner chose and verified still reads as public rates.
enum RatePlanSourcePresentation {
    static func sourceLabel(
        _ source: TariffSource,
        candidateKind: TariffSelectionCandidateKind? = nil
    ) -> String {
        if candidateKind == .aiHandoff {
            return String(localized: "bill.ratePlan.source.importedWithAI",
                          defaultValue: "Imported with AI assistant")
        }
        return switch source {
        case .tesla:
            String(localized: "bill.ratePlan.source.fromTesla", defaultValue: "From Tesla")
        case .estimated:
            String(localized: "bill.ratePlan.source.fromPublicRates",
                   defaultValue: "From public utility rates")
        case .manual:
            String(localized: "bill.ratePlan.source.enteredByYou", defaultValue: "Entered by you")
        }
    }

    /// Nil from older servers that don't record who chose a plan.
    static func chooserLabel(
        _ choiceKind: TariffSelectionChoiceKind?,
        updatedBy: TariffUpdatedByDTO?
    ) -> String? {
        switch choiceKind {
        case .automatic:
            return String(localized: "bill.ratePlan.source.chosenAutomatically",
                          defaultValue: "Chosen automatically")
        case .owner:
            // Someone else's choice never reads as the viewer's own.
            if updatedBy?.isCurrentUser == true {
                return String(localized: "bill.ratePlan.source.chosenByYou", defaultValue: "Chosen by you")
            }
            if let email = updatedBy?.email, !email.isEmpty {
                return String(localized: "bill.ratePlan.source.chosenByEmail",
                              defaultValue: "Chosen by \(email)")
            }
            return String(localized: "bill.ratePlan.source.chosenByHouseholdMember",
                          defaultValue: "Chosen by a household member")
        case nil:
            return nil
        }
    }

    /// Someone else's verification never reads as the viewer's own.
    static func verificationLabel(_ verification: TariffVerificationSummary?) -> String? {
        guard let verification else { return nil }
        if verification.verifiedByCurrentUser == true {
            return String(localized: "bill.ratePlan.source.verifiedByYou", defaultValue: "Verified by you")
        }
        if let email = verification.verifiedByEmail, !email.isEmpty {
            return String(localized: "bill.ratePlan.source.verifiedByEmail",
                          defaultValue: "Verified by \(email)")
        }
        return String(localized: "bill.ratePlan.source.verifiedByHouseholdMember",
                      defaultValue: "Verified by a household member")
    }

    /// An owner's override with a selection record can be put back to the Tesla plan it replaced;
    /// the review says if no Tesla original was saved for the chosen dates.
    static func canRestoreTesla(_ period: TariffPeriodDTO, in timeline: SiteTariffsTimelineResponse) -> Bool {
        timeline.supportsRatePlanSelection && period.choiceKind == .owner && period.source != .tesla
            && period.selectionId != nil && timeline.periods.contains { $0.periodId == period.periodId }
    }

    /// Public plans are offered for a US site with a chosen utility.
    static func offersPublicPlans(_ timeline: SiteTariffsTimelineResponse) -> Bool {
        let eligible = timeline.rateCountry?.eligibility == .unitedStates
            || timeline.estimates?.eligibility == .unitedStates
        return eligible && !(timeline.estimates?.utilityName ?? "").isEmpty
    }
}

/// Copy for the review an owner sees before a rate plan change applies.
enum RatePlanReviewPresentation {
    static var restoreActionTitle: String {
        String(localized: "bill.ratePlan.review.restoreActionTitle",
               defaultValue: "Restore Original Tesla Rate Plan")
    }

    static var acknowledgementLabel: String {
        String(localized: "bill.ratePlan.review.acknowledgementLabel",
               defaultValue: "I reviewed these changes")
    }

    static var verificationLabel: String {
        String(localized: "bill.ratePlan.review.verificationLabel",
               defaultValue: "I checked these details against my utility bill")
    }

    static var powerwallWarning: String {
        String(localized: "bill.ratePlan.review.powerwallWarning",
               defaultValue: """
               This changes the rates PWUsage uses for bills and savings estimates. \
               Your Powerwall will continue using the plan saved in Tesla. \
               Check the prices, time periods, export rates, and effective date against your utility bill.
               """)
    }

    static var referenceNote: String {
        String(localized: "bill.ratePlan.review.referenceNote",
               defaultValue: """
               This changes only the fixed comparison plan used for savings. \
               The rates for your energy and your Powerwall don't change.
               """)
    }

    static var refreshedNotice: String {
        String(localized: "bill.ratePlan.review.refreshedNotice",
               defaultValue: """
               Your rate plans changed since you opened this review. \
               Check the updated comparison before applying it.
               """)
    }

    static func rangeLabel(from start: String, to end: String?) -> String {
        let first = RatePlanTimelineFormatting.displayDate(start)
        guard let end else {
            return String(localized: "bill.ratePlan.review.rangeLabel.ongoing",
                          defaultValue: "From \(first), ongoing")
        }
        if start == end { return first }
        let last = RatePlanTimelineFormatting.displayDate(end)
        return String(localized: "bill.ratePlan.review.rangeLabel.range",
                      defaultValue: "\(first) – \(last)")
    }

    static func recalculationNote(_ preview: TariffSelectionPreviewResponse) -> String {
        guard preview.recalculatesHistory, let range = preview.recalculationRange else {
            return String(localized: "bill.ratePlan.review.recalculationNote.noChange",
                          defaultValue: "No past bills or savings change.")
        }
        if preview.recalculatesFromHistoryStart {
            return String(localized: "bill.ratePlan.review.recalculationNote.fromHistoryStart",
                          defaultValue: """
                          All past bills and savings estimates will be recalculated in the background.
                          """)
        }
        let start = RatePlanTimelineFormatting.displayDate(range.fromDate)
        return String(localized: "bill.ratePlan.review.recalculationNote.fromDate",
                      defaultValue: """
                      Bills and savings estimates from \(start) will be recalculated in the background.
                      """)
    }

    static func intervalHeadline(_ interval: TariffReviewAffectedInterval) -> String {
        if interval.after == nil, interval.kind != .restoreUnavailable {
            return String(localized: "bill.ratePlan.review.intervalHeadline.noFixedComparisonPlan",
                          defaultValue: "No fixed comparison plan for these dates")
        }
        return switch interval.kind {
        case .fillGap:
            String(localized: "bill.ratePlan.review.intervalHeadline.fillGap",
                   defaultValue: "Adds a plan where there was none")
        case .replace:
            if let name = interval.before?.name {
                String(localized: "bill.ratePlan.review.intervalHeadline.replaceNamed",
                       defaultValue: "Replaces \(name)")
            } else {
                String(localized: "bill.ratePlan.review.intervalHeadline.replaceCurrent",
                       defaultValue: "Replaces the current plan")
            }
        case .restore:
            String(localized: "bill.ratePlan.review.intervalHeadline.restore",
                   defaultValue: "Restores the saved Tesla plan")
        case .restoreUnavailable:
            String(localized: "bill.ratePlan.review.intervalHeadline.restoreUnavailable",
                   defaultValue: "No saved Tesla plan for these dates")
        }
    }

    /// Restoring writes only dates with a saved Tesla plan; the rest keep their current plan.
    static func keepsPlanLine(_ interval: TariffReviewAffectedInterval) -> String? {
        guard interval.kind == .restoreUnavailable else { return nil }
        guard let name = interval.before?.name else {
            return String(localized: "bill.ratePlan.review.keepsPlanLine.noPlan",
                          defaultValue: "These dates stay without a plan.")
        }
        return String(localized: "bill.ratePlan.review.keepsPlanLine.named",
                      defaultValue: "\(name) stays for these dates.")
    }

    /// Unchanged dates have no before and after to compare.
    static func comparesRates(_ interval: TariffReviewAffectedInterval) -> Bool {
        interval.kind != .restoreUnavailable
    }

    /// Why a gap shows a plan under Before: billing borrows it for days without a plan.
    static func fallbackNote(_ interval: TariffReviewAffectedInterval) -> String? {
        guard interval.beforeIsFallback, let name = interval.before?.name else { return nil }
        return String(localized: "bill.ratePlan.review.fallbackNote",
                      defaultValue: "These dates have no plan of their own, so bills use \(name) for them now.")
    }

    static func restorationNote(_ restoration: TariffIntervalRestorationProvenance) -> String? {
        switch restoration {
        case .notApplicable: nil
        case .preservesTeslaOriginal(let original):
            String(localized: "bill.ratePlan.review.restorationNote.preservesOriginal",
                   defaultValue: "\(original.name) from Tesla is kept, so you can restore it later.")
        case .restoringOriginal(let original):
            String(localized: "bill.ratePlan.review.restorationNote.restoringOriginal",
                   defaultValue: "Restores \(original.name), the Tesla plan saved for these dates.")
        case .unavailable(let reason): reason
        }
    }

    /// Exact boundaries, to the minute: Tesla schedules can change at times like 6:07.
    static func timeLabel(_ row: TariffAlignedTimeRow) -> String {
        let startsAtMidnight = row.fromHour == 0 && row.fromMinute == 0
        let endsAtMidnight = (row.toHour == 24 || row.toHour == 0) && row.toMinute == 0
        if startsAtMidnight, endsAtMidnight {
            return String(localized: "bill.ratePlan.review.timeLabel.allDay", defaultValue: "All day")
        }
        let start = clockTime(hour: row.fromHour, minute: row.fromMinute)
        let end = clockTime(hour: row.toHour, minute: row.toMinute)
        return String(localized: "bill.ratePlan.review.timeLabel.range",
                      defaultValue: "\(start) – \(end)")
    }

    private static func clockTime(hour: Int, minute: Int) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let components = DateComponents(year: 2000, month: 1, day: 1, hour: hour % 24, minute: minute)
        guard let date = calendar.date(from: components) else { return "\(hour):\(minute)" }
        // Internal GMT day key, not display copy: boundary times are built in this fixed en_US style
        // so each label matches the schedule minute for minute in every locale. Do not localize.
        let style = Date.FormatStyle(locale: Locale(identifier: "en_US"), calendar: calendar, timeZone: .gmt)
            .hour(.defaultDigits(amPM: .abbreviated))
            .minute(.twoDigits)
        // Match the app's other time labels, which use a plain space before AM/PM.
        return date.formatted(style).replacingOccurrences(of: "\u{202F}", with: " ")
    }

    static func seasonLabel(_ season: TariffAlignedSeasonComparison) -> String {
        let names = [season.beforeSeasonName, season.afterSeasonName].compactMap(\.self)
        let name = names.first == names.last ? names.first ?? "" : names.joined(separator: " → ")
        let fromMonth = RatePlanTimelineFormatting.monthAbbreviation(season.fromMonth)
        let toMonth = RatePlanTimelineFormatting.monthAbbreviation(season.toMonth)
        let dates = String(
            localized: "bill.ratePlan.review.seasonLabel.dates",
            defaultValue: """
            \(fromMonth) \(season.fromDay, format: .number.grouping(.never).precision(.fractionLength(0))) \
            – \(toMonth) \(season.toDay, format: .number.grouping(.never).precision(.fractionLength(0)))
            """)
        guard !name.isEmpty else { return dates }
        return String(localized: "bill.ratePlan.review.seasonLabel.named",
                      defaultValue: "\(name) · \(dates)")
    }

    /// "Peak $0.30 → Off-Peak $0.12", or "None" for a side with no rate.
    static func rateChange(
        before: TariffComparisonSlotRate?,
        after: TariffComparisonSlotRate?,
        rate: KeyPath<TariffComparisonSlotRate, Double>,
        currency: String
    ) -> String {
        func side(_ slot: TariffComparisonSlotRate?) -> String {
            guard let slot else {
                return String(localized: "bill.ratePlan.review.rateChange.none", defaultValue: "None")
            }
            let formatted = RateFormatting.formatRate(slot[keyPath: rate], currency: currency)
            let periodName = slot.touName.displayName
            return String(localized: "bill.ratePlan.review.rateChange.side",
                          defaultValue: "\(periodName) \(formatted)")
        }
        let old = side(before)
        let new = side(after)
        if old == new { return new }
        return String(localized: "bill.ratePlan.review.rateChange.changed",
                      defaultValue: "\(old) → \(new)")
    }
}
