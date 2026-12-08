import Foundation
import PWUsageCore

/// Copy and formatting for the rate plan history guide. Voice follows `docs/voice-and-terms.md`.
enum RatePlanHistoryPresentation {
    // MARK: Offer (Home accessory and Rate Plans card)

    static var accessoryTitle: String {
        String(localized: "bill.ratePlan.history.accessoryTitle", defaultValue: "Find your past rate plans")
    }

    static let accessorySymbol = "clock.arrow.circlepath"

    static var notNowLabel: String {
        String(localized: "bill.notNow", defaultValue: "Not now")
    }

    static var findButtonTitle: String {
        String(localized: "bill.ratePlan.history.findButtonTitle", defaultValue: "Find My Rate Plans")
    }

    static var notNowButtonTitle: String {
        String(localized: "bill.ratePlan.history.notNowButtonTitle", defaultValue: "Not Now")
    }

    static func accessorySubtitle(utilityName: String?, historyStart: String) -> String {
        let month = monthYear(historyStart)
        guard let utilityName, !utilityName.isEmpty else {
            return String(localized: "bill.ratePlan.history.accessorySubtitle.noUtility",
                          defaultValue: "Since \(month)")
        }
        return String(localized: "bill.ratePlan.history.accessorySubtitle.withUtility",
                      defaultValue: "\(utilityName) · since \(month)")
    }

    static func offerMessage(historyStart: String) -> String {
        let month = monthYear(historyStart)
        return String(localized: "bill.ratePlan.history.offerMessage",
                      defaultValue: """
                      Your system has been running since \(month). \
                      Want help finding the rate plans you’ve been on?
                      """)
    }

    // MARK: Titles and questions

    static var flowTitle: String {
        String(localized: "bill.ratePlan.history.flowTitle", defaultValue: "Your Rate Plans")
    }

    static var reviewTitle: String {
        String(localized: "bill.ratePlan.history.reviewTitle", defaultValue: "Review")
    }

    /// The navigation title: `Your Rate Plans` while asking, `Review` last.
    static func navigationTitle(_ flow: RatePlanHistoryFlow) -> String {
        flow.step == .review ? reviewTitle : flowTitle
    }

    static func question(_ flow: RatePlanHistoryFlow) -> String {
        let plan = flow.currentPlan.map { displayName($0.name) } ?? ""
        let start = monthYear(flow.history.historyStart)
        // The plan the walk is asking about starts here; the one before it ends the day before.
        let before = flow.spans.last.map { monthYear($0.from) } ?? ""
        switch flow.step {
        case .currentKind: return currentQuestion(flow, kind: true)
        case .currentPlan: return currentQuestion(flow, kind: false)
        case .sinceStart:
            guard flow.spans.count > 1 else {
                return String(localized: "bill.ratePlan.history.question.sinceStart",
                              defaultValue: "Have you been on \(plan) since \(start)?")
            }
            let newer = monthYear(flow.spans[flow.spans.count - 2].from)
            return String(localized: "bill.ratePlan.history.question.beforeSinceStart",
                          defaultValue: "Before \(newer), had you been on \(plan) since \(start)?")
        case .switchMonth:
            return String(localized: "bill.ratePlan.history.question.switchMonth",
                          defaultValue: "When did you switch to \(plan)?")
        case .kind:
            return String(localized: "bill.ratePlan.history.question.kindBefore",
                          defaultValue: "What kind of rate plan were you on before \(before)?")
        case .plan:
            return String(localized: "bill.ratePlan.history.question.planBefore",
                          defaultValue: "Which plan were you on before \(before)?")
        case .peakHours:
            return String(localized: "bill.ratePlan.history.question.peakHours",
                          defaultValue: "When does your Peak start and stop?")
        case .review: return reviewHeading(historyStart: flow.history.historyStart)
        }
    }

    /// With a Tesla plan the guide fills up to its start, so it asks about the plan there.
    private static func currentQuestion(_ flow: RatePlanHistoryFlow, kind: Bool) -> String {
        guard let end = flow.history.fillThrough else {
            return kind
                ? String(localized: "bill.ratePlan.history.question.currentKindNow",
                         defaultValue: "What kind of rate plan are you on now?")
                : String(localized: "bill.ratePlan.history.question.currentPlanNow",
                         defaultValue: "Which plan are you on now?")
        }
        let month = monthYear(end)
        return kind
            ? String(localized: "bill.ratePlan.history.question.currentKindInMonth",
                     defaultValue: "What kind of rate plan were you on in \(month)?")
            : String(localized: "bill.ratePlan.history.question.currentPlanInMonth",
                     defaultValue: "Which plan were you on in \(month)?")
    }

    // MARK: Buttons and pills

    static var continueTitle: String {
        String(localized: "bill.ratePlan.history.continueTitle", defaultValue: "Continue")
    }

    static var notSureTitle: String {
        String(localized: "bill.ratePlan.history.notSureTitle", defaultValue: "Not sure?")
    }

    static var yesTitle: String {
        String(localized: "bill.ratePlan.history.yesTitle", defaultValue: "Yes")
    }

    static var noTitle: String {
        String(localized: "bill.ratePlan.history.noTitle", defaultValue: "No")
    }

    static var changeTitle: String {
        String(localized: "bill.changeTitle", defaultValue: "Change")
    }

    static var saveTitle: String {
        String(localized: "bill.ratePlan.history.saveTitle", defaultValue: "Save Rate Plans")
    }

    static var savingTitle: String {
        String(localized: "bill.ratePlan.history.savingTitle", defaultValue: "Saving Rate Plans…")
    }

    static var retryTitle: String {
        String(localized: "bill.ratePlan.history.retryTitle", defaultValue: "Try Again")
    }

    static var kindMatchesTeslaPill: String {
        String(localized: "bill.ratePlan.history.kindMatchesTeslaPill",
               defaultValue: "Matches your Tesla rate plan")
    }

    static var hoursMatchTeslaPill: String {
        String(localized: "bill.ratePlan.history.hoursMatchTeslaPill",
               defaultValue: "Matches your Tesla plan")
    }

    static var closestPill: String {
        String(localized: "bill.ratePlan.history.closestPill", defaultValue: "Closest to your Tesla plan")
    }

    static var standardPill: String {
        String(localized: "bill.ratePlan.history.standardPill", defaultValue: "Standard plan")
    }

    static var assumedPill: String {
        String(localized: "bill.ratePlan.history.assumedPill", defaultValue: "Assumed")
    }

    /// The pill on a plan row: closest to the Tesla plan wins over the utility's standard plan.
    static func planPill(_ plan: RatePlanHistoryPlanDTO) -> String? {
        if plan.closest { return closestPill }
        return plan.isDefault ? standardPill : nil
    }

    // MARK: Kinds

    static func kindTitle(_ kind: RatePlanKind) -> String {
        switch kind {
        case .fixed:
            String(localized: "bill.ratePlan.history.kindTitle.fixed", defaultValue: "Fixed")
        case .timeOfUse:
            String(localized: "bill.ratePlan.history.kindTitle.timeOfUse", defaultValue: "Time of Use")
        }
    }

    /// The kinds a step offers, Fixed first; a kind with no plans that year is hidden.
    static func kinds(in plans: [RatePlanHistoryPlanDTO]) -> [RatePlanKind] {
        [RatePlanKind.fixed, .timeOfUse].filter { kind in plans.contains { $0.kind == kind } }
    }

    /// `One price all day, like $0.19/kWh`, from the cheapest Fixed plan.
    static func kindDetail(_ kind: RatePlanKind, in plans: [RatePlanHistoryPlanDTO]) -> String? {
        switch kind {
        case .fixed:
            guard let plan = plans.filter({ $0.kind == .fixed }).min(by: { $0.lowRate < $1.lowRate }) else {
                return nil
            }
            let example = fixedPrice(plan.lowRate)
            return String(localized: "bill.ratePlan.history.kindDetail.fixed",
                          defaultValue: "One price all day, like \(example)")
        case .timeOfUse:
            let options = plans.filter { $0.kind == .timeOfUse }
            guard let plan = options.first(where: \.closest) ?? options.first else { return nil }
            let low = price(plan.lowRate)
            let high = price(plan.highRate)
            return String(localized: "bill.ratePlan.history.kindDetail.timeOfUse",
                          defaultValue: "Off-Peak and Peak prices, like \(low) and \(high)")
        }
    }

    // MARK: Plans and hours

    /// The plan name without `(Single-Phase)` or `Single-Phase`, spaces collapsed.
    static func displayName(_ name: String) -> String {
        let stripped = name
            .replacingOccurrences(of: "(Single-Phase)", with: "", options: .caseInsensitive)
            .replacingOccurrences(of: "Single-Phase", with: "", options: .caseInsensitive)
        return stripped.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// The plan row's title: the display name, plus its Peak hours when another row in `plans` has the
    /// same name (`Residential Time-of-Use Rg 2 · Peak 7 AM – 7 PM`). A row grouping several Peak-hours
    /// options shows the span from the first window's start to the last window's end.
    static func planRowTitle(_ plan: RatePlanHistoryPlanDTO, among plans: [RatePlanHistoryPlanDTO]) -> String {
        let name = displayName(plan.name)
        let sharesName = plans.contains { $0.id != plan.id && displayName($0.name) == name }
        guard sharesName, let first = plan.peakWindows.first, let last = plan.peakWindows.last else { return name }
        let span = RatePlanPeakWindowDTO(label: first.label, fromHour: first.fromHour, toHour: last.toHour)
        let window = windowRow(span)
        return String(localized: "bill.ratePlan.history.planPeakTitle",
                      defaultValue: "\(name) · Peak \(window)")
    }

    /// `Off-Peak $0.10 · Peak $0.27`, or `$0.19/kWh` for a Fixed plan.
    static func priceRow(_ plan: RatePlanHistoryPlanDTO) -> String {
        switch plan.kind {
        case .fixed: return fixedPrice(plan.lowRate)
        case .timeOfUse:
            let low = price(plan.lowRate)
            let high = price(plan.highRate)
            return String(localized: "bill.ratePlan.history.priceRow.timeOfUse",
                          defaultValue: "Off-Peak \(low) · Peak \(high)")
        }
    }

    static func price(_ value: Double) -> String {
        // Public utility plans are US-priced, so the currency code stays USD; the locale only
        // decides how the amount is written.
        value.formatted(.currency(code: "USD").precision(.fractionLength(2)))
    }

    static func fixedPrice(_ value: Double) -> String {
        let formatted = price(value)
        return String(localized: "bill.ratePlan.history.fixedPrice",
                      defaultValue: "\(formatted)/kWh")
    }

    /// `8 AM – 8 PM`; midnight is 12 AM, noon 12 PM, and hour 24 is 12 AM.
    static func windowRow(_ window: RatePlanPeakWindowDTO) -> String {
        let start = hourLabel(window.fromHour)
        let end = hourLabel(window.toHour)
        return String(localized: "bill.ratePlan.history.windowRow",
                      defaultValue: "\(start) – \(end)")
    }

    static func hourLabel(_ hour: Int) -> String {
        let normalized = ((hour % 24) + 24) % 24
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        guard let date = calendar.date(
            from: DateComponents(year: 2000, month: 1, day: 1, hour: normalized)) else {
            return ""
        }
        var format = Date.FormatStyle.dateTime.hour()
        format.timeZone = .gmt
        // Match the app's other time labels, which use a plain space before AM/PM.
        return date.formatted(format).replacingOccurrences(of: "\u{202F}", with: " ")
    }

    static var hoursCaption: String {
        String(localized: "bill.ratePlan.history.hoursCaption", defaultValue: "Weekdays. Weekends are Off-Peak.")
    }

    // MARK: Help sheet

    static var helpTitle: String {
        String(localized: "bill.ratePlan.history.helpTitle", defaultValue: "Which Kind Is It?")
    }

    static var helpIntro: String {
        String(localized: "bill.ratePlan.history.helpIntro", defaultValue: "Look at the energy charges on your bill.")
    }

    static var helpTimeOfUseBullets: [String] {
        [
            String(localized: "bill.ratePlan.history.helpTimeOfUseBulletChargelines",
                   defaultValue: "• Separate “On-peak” and “Off-peak” kWh lines"),
            String(localized: "bill.ratePlan.history.helpTimeOfUseBulletWords",
                   defaultValue: "• The words “Time of Use”, “TOU” or “Time-of-Day”")
        ]
    }

    static var helpFixedBullets: [String] {
        [
            String(localized: "bill.ratePlan.history.helpFixedBulletOnePrice",
                   defaultValue: "• One kWh line at one price"),
            String(localized: "bill.ratePlan.history.helpFixedBulletWords",
                   defaultValue: "• “Residential service” or “Standard”")
        ]
    }

    static var stillNotSureTitle: String {
        String(localized: "bill.ratePlan.history.stillNotSureTitle", defaultValue: "Still Not Sure")
    }

    static var doneTitle: String {
        String(localized: "bill.ratePlan.history.doneTitle", defaultValue: "Done")
    }

    static func planCodesTitle(utilityName: String) -> String {
        String(localized: "bill.ratePlan.history.planCodesTitle",
               defaultValue: "\(utilityName) plan codes")
    }

    /// One row per plan in effect: `Residential Rg 1 · Fixed`.
    static func planCodeRow(_ plan: RatePlanHistoryPlanDTO) -> String {
        let name = displayName(plan.name)
        let kind = kindTitle(plan.kind)
        return String(localized: "bill.ratePlan.history.planCodeRow",
                      defaultValue: "\(name) · \(kind)")
    }

    static func stillNotSureCaption(hasTeslaPlan: Bool) -> String {
        hasTeslaPlan
            ? String(localized: "bill.ratePlan.history.stillNotSureCaption.teslaPlan",
                     defaultValue: "We’ll go with your Tesla rate plan.")
            : String(localized: "bill.ratePlan.history.stillNotSureCaption.standardPlan",
                     defaultValue: "We’ll go with your utility’s standard plan.")
    }

    // MARK: Review

    static var reviewFooter: String {
        String(localized: "bill.ratePlan.history.reviewFooter",
               defaultValue: "Priced from public utility rates. You can edit them in Rate Plans.")
    }

    static var teslaRowCaption: String {
        String(localized: "bill.ratePlan.history.teslaRowCaption", defaultValue: "Your Tesla rate plan")
    }

    /// The greyed Tesla row in review: the plan Tesla reports, from the day after the last span the
    /// guide fills; built by `teslaRow(history:teslaPlanName:)` in `RatePlanHistoryPresentation+Review`.
    struct TeslaRow: Equatable {
        let name: String
        let range: String
    }

    // MARK: Errors

    static var loadFailureMessage: String {
        String(localized: "bill.ratePlan.history.loadFailureMessage",
               defaultValue: "Couldn’t load your utility’s rate plans. Check your connection and try again.")
    }

    static var saveFailureMessage: String {
        String(localized: "bill.ratePlan.history.saveFailureMessage",
               defaultValue: "Couldn’t save your rate plans. Check your connection and try again.")
    }

    /// A server 400/409 message is shown as-is; anything else gets the generic save failure.
    static func saveErrorMessage(for error: any Error) -> String {
        serverMessage(in: error) ?? saveFailureMessage
    }

    /// A server 400/409 message (`Choose a utility first.`) is shown as-is; anything else gets the
    /// generic load failure.
    static func loadErrorMessage(for error: any Error) -> String {
        serverMessage(in: error) ?? loadFailureMessage
    }

    private static func serverMessage(in error: any Error) -> String? {
        guard case .requestRejected(let status, let message?) = error as? PWUsageAPIError,
              status == 400 || status == 409, !message.isEmpty else { return nil }
        return message
    }
}
