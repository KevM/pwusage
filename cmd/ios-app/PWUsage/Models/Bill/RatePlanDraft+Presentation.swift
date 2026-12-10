import Foundation
import PWUsageCore

extension RatePlanDraft {
    var validationMessage: String? { validationIssue()?.message }
    var nameProblem: String? { nameIssue?.message }
}

extension RatePlanDraft.ValidationIssue {
    var message: String {
        switch self {
        case .missingName:
            String(localized: "bill.ratePlan.draft.validation.missingName",
                   defaultValue: "Name this rate plan.")
        case .duplicateName(let name):
            String(localized: "bill.ratePlan.draft.validation.duplicateName",
                   defaultValue: "Another rate plan is already named \"\(name)\". Choose a different name.")
        case .missingStartDate:
            String(localized: "bill.ratePlan.draft.validation.missingStartDate",
                   defaultValue: "Choose a start date.")
        case .missingEndDate:
            String(localized: "bill.ratePlan.draft.validation.missingEndDate",
                   defaultValue: "Choose an end date, or choose Ongoing.")
        case .startTooFarInFuture:
            String(localized: "bill.ratePlan.draft.validation.startTooFarInFuture",
                   defaultValue: "Effective start date can be at most a year from today.")
        case .endBeforeStart:
            String(localized: "bill.ratePlan.draft.validation.endBeforeStart",
                   defaultValue: "Effective end date must be on or after the start date.")
        case .missingSeasons:
            String(localized: "bill.ratePlan.draft.validation.missingSeasons",
                   defaultValue: "Add at least one season.")
        case .invalidSeasonMonths:
            String(localized: "bill.ratePlan.draft.validation.invalidSeasonMonths",
                   defaultValue: "Invalid season months.")
        case .incompleteYearCoverage:
            String(localized: "bill.ratePlan.draft.validation.incompleteYearCoverage",
                   defaultValue: "Seasons must cover all 12 calendar months without gaps or overlaps.")
        case .missingSeasonName:
            String(localized: "bill.ratePlan.draft.validation.missingSeasonName",
                   defaultValue: "Every season needs a name.")
        case .schedule(let season, let isWeekday, let issue):
            scheduleMessage(season: season, isWeekday: isWeekday, issue: issue)
        case .invalidBuyRate(let season):
            String(localized: "bill.ratePlan.draft.validation.invalidBuyRate",
                   defaultValue: "\(season): enter a valid Buy rate (0 to $10.00, up to 5 decimal places).")
        case .invalidSellRate(let season):
            String(localized: "bill.ratePlan.draft.validation.invalidSellRate",
                   defaultValue: "\(season): enter a valid Sell rate (0 to $10.00, up to 5 decimal places).")
        }
    }

    /// Whole sentences per schedule state, so each locale word order stays intact.
    private func scheduleMessage(season: String, isWeekday: Bool, issue: SeasonDraft.ScheduleIssue) -> String {
        switch (isWeekday, issue) {
        case (true, .missingPeriods):
            String(localized: "bill.ratePlan.draft.schedule.weekdayMissingPeriods",
                   defaultValue: "\(season) weekdays needs at least one rate period.")
        case (false, .missingPeriods):
            String(localized: "bill.ratePlan.draft.schedule.weekendMissingPeriods",
                   defaultValue: "\(season) weekends needs at least one rate period.")
        case (true, .zeroLengthPeriod):
            String(localized: "bill.ratePlan.draft.schedule.weekdayZeroLengthPeriod",
                   defaultValue: "\(season) weekdays contains a zero-length rate period.")
        case (false, .zeroLengthPeriod):
            String(localized: "bill.ratePlan.draft.schedule.weekendZeroLengthPeriod",
                   defaultValue: "\(season) weekends contains a zero-length rate period.")
        case (true, .incompleteDayCoverage):
            String(localized: "bill.ratePlan.draft.schedule.weekdayIncompleteDayCoverage",
                   defaultValue: "\(season) weekdays must cover all 24 hours without gaps or overlaps.")
        case (false, .incompleteDayCoverage):
            String(localized: "bill.ratePlan.draft.schedule.weekendIncompleteDayCoverage",
                   defaultValue: "\(season) weekends must cover all 24 hours without gaps or overlaps.")
        }
    }
}

extension DayPeriodDraft {
    var formattedTimeRange: String {
        if isAllDay {
            return String(localized: "bill.ratePlan.draft.timeRange.allDay",
                          defaultValue: "12:00 AM – 12:00 AM")
        }
        let startText = RatePlanTimelineFormatting.slotTimeLabel(startSlot)
        let endText = RatePlanTimelineFormatting.slotTimeLabel(endSlot)
        return String(localized: "bill.ratePlan.draft.timeRange.range",
                      defaultValue: "\(startText) – \(endText)")
    }
}
