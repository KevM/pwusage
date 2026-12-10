import Foundation
import PWUsageCore

extension SmartShiftPresentation {
    // MARK: - How this is worked out

    /// "Off-Peak" for a server key like "OFF_PEAK"; tariff names pass through.
    static func periodTitle(_ key: String, timing: LoadTiming) -> String {
        DashboardPresentation.tariffPeriodTitle(timing.tariffTimeline.first { $0.periodKey == key }?.name ?? key)
    }

    /// Every pricing period, in the order the tariff reaches them.
    static func periodRows(timing: LoadTiming, currencyCode: String) -> [PeriodRow] {
        var order: [String] = []
        for segment in timing.tariffTimeline.sorted(by: { $0.start < $1.start })
            where !order.contains(segment.periodKey) {
            order.append(segment.periodKey)
        }
        let periods = timing.pricingPeriods.enumerated().sorted { left, right in
            (order.firstIndex(of: left.element.name) ?? order.count + left.offset)
                < (order.firstIndex(of: right.element.name) ?? order.count + right.offset)
        }
        return periods.map { _, period in
            PeriodRow(
                name: periodTitle(period.name, timing: timing),
                buy: DashboardPresentation.loadRate(period.buyRate, code: currencyCode),
                sell: DashboardPresentation.loadRate(period.sellRate, code: currencyCode),
                balance: timing.hasCycleData
                    ? balanceLabel(period.cycleNetExportKwh)
                    : String(localized: "home.dashboard.noBankYet", defaultValue: "No bank yet")
            )
        }
    }

    /// Everything `costBreakdowns` reads.
    struct CostBreakdownInputs {
        let comparison: LoadTimingForecastEstimator.Comparison
        let profile: LoadProfile
        let timing: LoadTiming
        let now: Date
        /// `nil` where no bill date is shown.
        let billingCycleEnd: Date?
        let currencyCode: String
        let timeZone: String
    }

    /// For each period the recommended run draws on: the part its bank covers and the part bought.
    /// Banks are read where the bill is, at the projection end: the lane's bank after
    /// the run plus the run's draw gives the bank it drew from.
    /// The recommended start's arithmetic, then starting now's (just now's when they're the same).
    static func costBreakdowns(_ inputs: CostBreakdownInputs) -> [CostBreakdown] {
        Context(profile: inputs.profile, comparison: inputs.comparison, timing: inputs.timing, now: inputs.now,
                billingCycleEnd: inputs.billingCycleEnd, currencyCode: inputs.currencyCode,
                timeZone: inputs.timeZone).costBreakdowns
    }

    /// The selected time's arithmetic first, so the sheet opens on what the screen was showing.
    static func breakdowns(_ breakdowns: [CostBreakdown], leading id: SmartShiftChoiceID) -> [CostBreakdown] {
        id == .now && breakdowns.count > 1 ? breakdowns.reversed() : breakdowns
    }

    /// "Charging tomorrow at 8:00 AM would be cheaper if the sun holds, but …", when the
    /// safety rule turned down a cheaper start; otherwise `nil`.
    static func ruledOutNote(
        comparison: LoadTimingForecastEstimator.Comparison, profile: LoadProfile, timing: LoadTiming,
        now: Date, timeZone: String) -> String? {
        guard let ruledOut = comparison.ruledOut else { return nil }
        let context = Context(profile: profile, comparison: comparison, timing: timing, now: now, billingCycleEnd: nil,
                              currencyCode: "USD", timeZone: timeZone)
        let gerundVerb = context.gerundVerb
        let period = context.name(ruledOut.periodKey)
        let safetyEnd = shortDate(comparison.safetyEnd, timeZone: timeZone)
        if ruledOut.start <= comparison.horizonStart {
            return String(localized: "smartShift.ruledOut.now",
                          defaultValue: """
                          \(gerundVerb) now would be cheaper if the sun holds, but a cloudy week could leave \
                          \(period) more than \(shortfallKwh) kWh short by \(safetyEnd), so it isn't suggested.
                          """)
        }
        let time = context.when(ruledOut.start)
        return String(localized: "smartShift.ruledOut.timed",
                      defaultValue: """
                      \(gerundVerb) \(time) would be cheaper if the sun holds, but a cloudy week could leave \
                      \(period) more than \(shortfallKwh) kWh short by \(safetyEnd), so it isn't suggested.
                      """)
    }

    /// "3", the most a cloudy week may leave a bank short.
    static var shortfallKwh: String {
        LoadTimingForecastEstimator.safetyShortfallKwh.formatted(.number.precision(.fractionLength(0)))
    }

    /// "Nov 10" in the site's time zone.
    static func shortDate(_ date: Date, timeZone: String) -> String {
        var style = Date.FormatStyle.dateTime.month(.abbreviated).day()
        style.timeZone = TimeZone(identifier: timeZone) ?? .current
        return date.formatted(style)
    }

    /// "Charge" → "Charging", "Wash" → "Washing", "Start" → "Starting", "Bake" → "Baking".
    /// The input's case is preserved: "RUN" → "RUNNING".
    static func gerund(_ verb: String) -> String {
        let lower = verb.lowercased()
        if lower.hasSuffix("e"), !lower.hasSuffix("ee"), !lower.hasSuffix("ye"), !lower.hasSuffix("oe"),
           lower.count > 2 {
            return addingIng(to: String(verb.dropLast()))
        }
        // A short consonant-vowel-consonant verb doubles its last letter: "Run" → "Running".
        let vowels = Set("aeiou")
        let letters = Array(lower)
        if letters.count == 3, !vowels.contains(letters[0]), vowels.contains(letters[1]),
           !vowels.contains(letters[2]), !"wxy".contains(letters[2]) {
            return addingIng(to: verb + String(verb.suffix(1)))
        }
        return addingIng(to: verb)
    }

    /// "ing" for a lower-case stem, "ING" when the stem ends in a capital.
    private static func addingIng(to stem: String) -> String {
        stem + (stem.last?.isUppercase == true ? "ING" : "ing")
    }

    // MARK: - Blocked states

    static func blockedMessage(_ inputs: BlockerInputs) -> String? {
        if inputs.refreshUnavailable { return refreshFailedMessage }
        if !inputs.timing.hasTariff { return missingRatePlanMessage }
        switch inputs.result.unavailableReason {
        case .none:
            return nil
        case .staleBalance:
            return staleMessage
        case .missingTariff:
            return missingRatePlanMessage
        case .incompleteBalance:
            return incompleteBalanceMessage
        case .noFittingRun:
            if let hours = durationHours(of: inputs.profile),
               inputs.now.addingTimeInterval(hours * 3600) > inputs.billingCycleEnd {
                return billingCycleMessage
            }
            return tooLongMessage
        case .noEnergyNeeded:
            return noEnergyMessage
        case .invalidInput, .incompleteCoverage, .incompleteContext:
            return cannotCompareMessage
        }
    }

    static func durationHours(of profile: LoadProfile) -> Double? {
        if profile.kind == .car {
            return profile.carSettings.flatMap(LoadTimingEstimator.carChargeEstimate(settings:))?.durationHours
        }
        return profile.durationHours
    }

    static func energyKwh(of profile: LoadProfile) -> Double? {
        if profile.kind == .car {
            return profile.carSettings.flatMap(LoadTimingEstimator.carChargeEstimate(settings:))?.wallKwh
        }
        return profile.energyKwh
    }

    // MARK: - Number formats

    /// Whole kWh with a sign: "+18", "−6", "0". Uses a true minus sign.
    static func signedKwh(_ kwh: Double) -> String {
        let value = roundedKwh(kwh)
        if value > 0 {
            return String(localized: "smartShift.signedKwh.positive",
                          defaultValue: "+\(value, format: .number.grouping(.never))")
        }
        if value < 0 {
            let magnitude = -value
            return String(localized: "smartShift.signedKwh.negative",
                          defaultValue: "\u{2212}\(magnitude, format: .number.grouping(.never))")
        }
        return String(localized: "smartShift.signedKwh.zero", defaultValue: "0")
    }

    /// "18 kWh banked", "6 kWh owed" or "0 kWh". Words rather than signs, because the
    /// charts plot an owed bank above zero, where a minus sign would read backwards.
    static func balanceLabel(_ kwh: Double) -> String {
        let value = roundedKwh(kwh)
        if value > 0 {
            return String(localized: "smartShift.balance.banked",
                          defaultValue: "\(value, format: .number.grouping(.never)) kWh banked")
        }
        if value < 0 {
            let magnitude = -value
            return String(localized: "smartShift.balance.owed",
                          defaultValue: "\(magnitude, format: .number.grouping(.never)) kWh owed")
        }
        return String(localized: "smartShift.balance.zero", defaultValue: "0 kWh")
    }

    /// A chart line's end, read with the same banked/owed words as `balanceLabel`.
    static func endLabel(_ kwh: Double) -> String {
        balanceLabel(kwh)
    }

    static func roundedKwh(_ kwh: Double) -> Int {
        guard kwh.isFinite else { return 0 }
        return Int(kwh.rounded())
    }

    // MARK: - Verdict
}
