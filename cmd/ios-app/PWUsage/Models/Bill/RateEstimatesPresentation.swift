import Foundation
import PWUsageCore

/// The one setup step a site needs before its days can be priced from public rates.
enum RateEstimatesPrompt: Equatable, Sendable {
    /// The site's country is unconfirmed; public utility rates only cover US homes.
    case confirmCountry
    case pickUtility
    case pickPlan
}

/// Copy for rate plan start-date sources, estimated days and setup prompts.
enum RateEstimatesPresentation {
    static func startSourceLabel(_ source: TariffStartSource?) -> String? {
        switch source {
        case .urdb:
            String(localized: "bill.ratePlan.source.fromPublicRates", defaultValue: "From public utility rates")
        case .teslaFirstSeen:
            String(localized: "bill.rateEstimates.startSource.teslaFirstSeen",
                   defaultValue: "First seen in Tesla")
        case .assumedJan1:
            String(localized: "bill.rateEstimates.startSource.assumedJanuary1",
                   defaultValue: "Assumed January 1")
        case .historyStart:
            String(localized: "bill.rateEstimates.startSource.historyStart",
                   defaultValue: "From your first day of data")
        case nil: nil
        }
    }

    static func estimateNote(for period: TariffPeriodDTO) -> String? {
        guard period.source == .estimated else { return nil }
        return String(localized: "bill.rateEstimates.estimateNote",
                      defaultValue: """
                      Estimated from public utility rates. Add your rate plan for a better figure.
                      """)
    }

    static func outOfDateNotice(_ estimates: SiteRateEstimatesDTO?) -> String? {
        guard let estimates, estimates.teslaPlanOutOfDate else { return nil }
        guard let start = estimates.newerPlanStart else {
            return String(localized: "bill.rateEstimates.outOfDateNotice.noDate",
                          defaultValue: """
                          Your Tesla rate plan may be out of date. \
                          Check your bill, then change PWUsage’s plan, \
                          or update the plan in the Tesla app and sync.
                          """)
        }
        let date = RatePlanTimelineFormatting.displayDate(start)
        return String(localized: "bill.rateEstimates.outOfDateNotice.withDate",
                      defaultValue: """
                      Your Tesla rate plan may be out of date: newer public rates took effect \(date). \
                      Check your bill, then change PWUsage’s plan, \
                      or update the plan in the Tesla app and sync.
                      """)
    }

    static func mayBeOutdatedNote(_ estimates: SiteRateEstimatesDTO?) -> String? {
        guard let estimates, estimates.mayBeOutdated, let start = estimates.newestRevisionStart else {
            return nil
        }
        let date = RatePlanTimelineFormatting.displayDate(start)
        return String(localized: "bill.rateEstimates.mayBeOutdatedNote",
                      defaultValue: """
                      These estimated rates started \(date) and may be out of date. \
                      Add your rate plan for a better figure.
                      """)
    }

    static func prompt(_ estimates: SiteRateEstimatesDTO?) -> RateEstimatesPrompt? {
        if estimates?.needsCountryConfirmation == true { return .confirmCountry }
        return switch estimates?.status {
        case .needsUtility: .pickUtility
        case .needsPlan: .pickPlan
        case .pending, .ready, .skipped, .failed, nil: nil
        }
    }

    // MARK: Prompt copy

    static func accessoryTitle(_ prompt: RateEstimatesPrompt) -> String {
        switch prompt {
        case .confirmCountry:
            String(localized: "bill.rateEstimates.accessoryTitle.confirmCountry",
                   defaultValue: "Confirm your home’s country")
        case .pickUtility:
            String(localized: "bill.rateEstimates.accessoryTitle.pickUtility",
                   defaultValue: "Choose your utility")
        case .pickPlan:
            String(localized: "bill.rateEstimates.accessoryTitle.pickPlan",
                   defaultValue: "Choose your rate plan")
        }
    }

    static func accessorySubtitle(_ prompt: RateEstimatesPrompt, utilityName: String?) -> String {
        switch prompt {
        case .confirmCountry:
            String(localized: "bill.rateEstimates.accessorySubtitle.confirmCountry",
                   defaultValue: "Public utility rates cover US homes")
        case .pickUtility:
            String(localized: "bill.rateEstimates.accessorySubtitle.pickUtility",
                   defaultValue: "To estimate rates for days without a plan")
        case .pickPlan:
            if let name = nonEmpty(utilityName) {
                String(localized: "bill.rateEstimates.accessorySubtitle.pickPlanNamed",
                       defaultValue: "\(name) · prices days without a plan")
            } else {
                String(localized: "bill.rateEstimates.accessorySubtitle.pickPlanUnnamed",
                       defaultValue: "Your utility · prices days without a plan")
            }
        }
    }

    static func cardTitle(_ prompt: RateEstimatesPrompt) -> String {
        accessoryTitle(prompt)
    }

    static func cardMessage(_ prompt: RateEstimatesPrompt, utilityName: String?) -> String {
        switch prompt {
        case .confirmCountry:
            String(localized: "bill.rateEstimates.cardMessage.confirmCountry",
                   defaultValue: """
                   Public utility rates are available for US homes. \
                   Confirm your home’s country to use them.
                   """)
        case .pickUtility:
            String(localized: "bill.rateEstimates.cardMessage.pickUtility",
                   defaultValue: "Your utility’s public rates can estimate days without a rate plan.")
        case .pickPlan:
            if let name = nonEmpty(utilityName) {
                String(localized: "bill.rateEstimates.cardMessage.pickPlanNamed",
                       defaultValue: "Your \(name) plan’s public rates can estimate days without a rate plan.")
            } else {
                String(localized: "bill.rateEstimates.cardMessage.pickPlanUnnamed",
                       defaultValue: "Your plan’s public rates can estimate days without a rate plan.")
            }
        }
    }

    static func buttonTitle(_ prompt: RateEstimatesPrompt) -> String {
        switch prompt {
        case .confirmCountry:
            String(localized: "bill.rateEstimates.buttonTitle.confirmCountry", defaultValue: "Confirm Country")
        case .pickUtility:
            String(localized: "bill.rateEstimates.buttonTitle.pickUtility", defaultValue: "Choose Utility")
        case .pickPlan:
            String(localized: "bill.rateEstimates.buttonTitle.pickPlan", defaultValue: "Choose Rate Plan")
        }
    }

    /// The utility named in the plan picker's copy; `utility` when no name is known.
    static func planPickerUtilityName(_ name: String?) -> String {
        if let name = nonEmpty(name) { return name }
        return String(localized: "bill.rateEstimates.planPickerUtilityFallback", defaultValue: "utility")
    }

    /// The may-be-outdated note for the fixed (reference) plan. Shown only when the reference estimate
    /// covers today and no estimated rate plan does, since Rate Plans already shows that note otherwise.
    static func fixedPlanMayBeOutdatedNote(
        _ estimates: SiteRateEstimatesDTO?,
        referencePeriods: [TariffPeriodDTO],
        periods: [TariffPeriodDTO]
    ) -> String? {
        let referenceCoversToday = referencePeriods.contains { $0.isCurrentToday && $0.source == .estimated }
        let actualCoversToday = periods.contains { $0.isCurrentToday && $0.source == .estimated }
        guard referenceCoversToday, !actualCoversToday else { return nil }
        return mayBeOutdatedNote(estimates)
    }

    static var addRatePlanButtonTitle: String {
        String(localized: "bill.rateEstimates.addRatePlanButtonTitle", defaultValue: "Add Rate Plan")
    }

    static var notNowLabel: String {
        String(localized: "bill.notNow", defaultValue: "Not now")
    }

    /// The Utility row in Rate Plans; `Not Set` until a utility is chosen or skipped.
    static func utilityRowValue(_ estimates: SiteRateEstimatesDTO) -> String {
        if estimates.eligibility == .outsideUS {
            return String(localized: "bill.rateEstimates.utilityRowValue.usHomesOnly",
                          defaultValue: "US Homes Only")
        }
        if estimates.needsCountryConfirmation == true {
            return String(localized: "bill.rateEstimates.buttonTitle.confirmCountry", defaultValue: "Confirm Country")
        }
        if let name = nonEmpty(estimates.utilityName) { return name }
        return String(localized: "bill.rateEstimates.utilityRowValue.notSet", defaultValue: "Not Set")
    }

    /// The utility row asks for the country first while it is unconfirmed, and lets an owner
    /// outside the US correct it, since public utility rates cover only US homes.
    static func addRatePlanTitle(for timeline: SiteTariffsTimelineResponse) -> String {
        timeline.supportsRatePlanSelection
            ? String(localized: "bill.rateEstimates.addRatePlanTitle.changePlan", defaultValue: "Change Plan")
            : addRatePlanButtonTitle
    }

    static func utilityRowPrompt(_ estimates: SiteRateEstimatesDTO?) -> RateEstimatesPrompt {
        guard let estimates else { return .pickUtility }
        return estimates.needsCountryConfirmation == true || estimates.eligibility == .outsideUS
            ? .confirmCountry : .pickUtility
    }

    private static func nonEmpty(_ name: String?) -> String? {
        guard let name, !name.isEmpty else { return nil }
        return name
    }
}
