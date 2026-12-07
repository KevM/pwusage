import Foundation
import PWUsageCore

extension SmartShiftPresentation {
    // MARK: - Verdict

    /// Where the action word came from, so sentences can pick whole-sentence variants for the
    /// app's own words while a person's own word (explicit, or opening their Job's name) stays verbatim.
    enum VerbForm {
        case explicit(String)
        case charge
        case starter(String)
        case start
    }

    struct Context {
        let profile: LoadProfile
        let comparison: LoadTimingForecastEstimator.Comparison
        let timing: LoadTiming
        let now: Date
        /// `nil` where no bill date is shown.
        let billingCycleEnd: Date?
        let currencyCode: String
        let timeZone: String

        var isNow: Bool { comparison.recommendedStart <= comparison.horizonStart }

        func shortDate(_ date: Date) -> String { SmartShiftPresentation.shortDate(date, timeZone: timeZone) }

        /// An explicit action word wins. Otherwise it comes from the kind, never the name, which is the person's
        /// to change; appliances keep "Wash"/"Dry" only while the name still opens with one of them.
        private var verbForm: VerbForm {
            if let explicit = profile.actionVerb?.trimmingCharacters(in: .whitespacesAndNewlines),
               !explicit.isEmpty {
                return .explicit(explicit)
            }
            if profile.kind == .car { return .charge }
            if profile.kind == .appliance, let first = profile.name.split(separator: " ").first,
               Self.starterApplianceVerbs.contains(first.lowercased()) {
                return .starter(String(first))
            }
            return .start
        }

        private static let starterApplianceVerbs: Set<String> = ["wash", "dry"]

        var verb: String {
            switch verbForm {
            case .explicit(let word), .starter(let word):
                word
            case .charge:
                String(localized: "smartShift.verb.charge", defaultValue: "Charge")
            case .start:
                String(localized: "smartShift.verb.start", defaultValue: "Start")
            }
        }

        /// The action word as a gerund ("Charging …"), for a sentence that opens with it.
        /// The app's own words carry their gerund as a translated whole word; a person's own
        /// word goes through `SmartShiftPresentation.gerund` as before.
        var gerundVerb: String {
            switch verbForm {
            case .explicit(let word), .starter(let word):
                SmartShiftPresentation.gerund(word)
            case .charge:
                String(localized: "smartShift.verb.charging", defaultValue: "Charging")
            case .start:
                String(localized: "smartShift.verb.starting", defaultValue: "Starting")
            }
        }

        var nowLabel: String {
            let actionVerb = verb
            return String(localized: "smartShift.verb.now", defaultValue: "\(actionVerb) now")
        }

        func money(_ amount: Double) -> String { DashboardPresentation.currency(amount, code: currencyCode) }

        /// "at 4:30 PM", or "tomorrow at 4:30 PM" when the start falls on a later local day,
        /// with the day first so it can't be missed. `capitalized` opens a sentence or a choice tile.
        func when(_ date: Date, capitalized: Bool = false) -> String {
            let clock = DashboardPresentation.date(date, timeZoneIdentifier: timeZone,
                                                   dateStyle: .none, timeStyle: .short)
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = TimeZone(identifier: timeZone) ?? .current
            if calendar.isDate(date, inSameDayAs: now) {
                return capitalized
                    ? String(localized: "smartShift.when.capitalizedAt", defaultValue: "At \(clock)")
                    : String(localized: "smartShift.when.at", defaultValue: "at \(clock)")
            }
            return capitalized
                ? String(localized: "smartShift.when.capitalizedTomorrowAt",
                         defaultValue: "Tomorrow at \(clock)")
                : String(localized: "smartShift.when.tomorrowAt", defaultValue: "tomorrow at \(clock)")
        }

        func name(_ key: String) -> String {
            periodTitle(key, timing: timing)
        }

        func periodKey(at date: Date) -> String? {
            timing.tariffTimeline.first { $0.start <= date && date < $0.end }?.periodKey
        }

        func startKwh(_ key: String) -> Double? {
            comparison.lanes.first { $0.periodKey == key }?.startKwh
        }

        /// Shorter is better only when the recommendation is also the cheaper bar:
        /// never when no start is safe, and not when the safe start costs more than now.
        var claimsSaving: Bool {
            guard !isNow else { return false }
            switch comparison.safety {
            case .nowSafe: return true
            case .nowUnsafe:
                return comparison.costNow - comparison.recommendedCost
                    > LoadTimingForecastEstimator.currencyMinorUnit(currencyCode)
            case .noSafeStart: return false
            }
        }

        func verdict(forecast: ForecastAvailability) -> SmartShiftVerdict {
            let projectionEnd = shortDate(comparison.projectionEnd)
            return SmartShiftVerdict(
                title: title,
                subtitle: subtitle,
                choices: choices,
                chartTitle: String(localized: "smartShift.chart.title", defaultValue: "Distance to net zero"),
                chartSubtitle: String(localized: "smartShift.chart.subtitle",
                                      defaultValue: "kWh owed or banked by \(projectionEnd)"),
                rateBars: guidedBars,
                slot: slot,
                why: why,
                notes: notes(forecast: forecast)
            )
        }

        func rateValue(_ key: String, sell: Bool) -> Double? {
            let segment = timing.tariffTimeline.first { $0.periodKey == key }
            return sell ? segment?.sellRate : segment?.buyRate
        }

        func rate(_ key: String, sell: Bool) -> String {
            DashboardPresentation.loadRate(rateValue(key, sell: sell), code: currencyCode)
        }

        /// Starting now's draws, against each bank at the projection end.
        var nowDraws: [Draw] {
            let duration = comparison.recommendedEnd.timeIntervalSince(comparison.recommendedStart)
            return draws(from: now, to: now.addingTimeInterval(duration), inputs: .init(
                profile: profile, timing: timing, laneEnd: { $0.projectedAfterStartNowKwh },
                lanes: comparison.lanes))
        }

        /// The recommended start's draws, against each bank at the projection end.
        var laterDraws: [Draw] {
            draws(from: comparison.recommendedStart, to: comparison.recommendedEnd, inputs: .init(
                profile: profile, timing: timing, laneEnd: { $0.projectedAfterRecommendedKwh },
                lanes: comparison.lanes))
        }

        var costBreakdowns: [CostBreakdown] {
            let startNow = breakdown(title: nowLabel, total: comparison.costNow, draws: nowDraws)
            guard !isNow else { return [startNow] }
            let actionVerb = verb
            let time = when(comparison.recommendedStart)
            let laterTitle = String(localized: "smartShift.breakdown.laterTitle",
                                    defaultValue: "\(actionVerb) \(time)")
            let later = breakdown(title: laterTitle,
                                  total: comparison.recommendedCost,
                                  draws: laterDraws)
            return [later, startNow]
        }

        func breakdown(title: String, total: Double, draws: [Draw]) -> CostBreakdown {
            var lines: [CostLine] = []
            var notes: [String] = []
            for draw in draws {
                let period = name(draw.key)
                let bought = draw.kwh - draw.fromBank
                if draw.fromBank >= 0.05 {
                    let sellRate = rate(draw.key, sell: true)
                    let fromBank = draw.fromBank
                    let detail = String(
                        localized: "smartShift.breakdown.line.fromBank",
                        defaultValue: """
                        \(fromBank, format: .number.precision(.fractionLength(1))) kWh from your bank × \
                        \(sellRate) credit
                        """)
                    lines.append(CostLine(
                        period: period,
                        detail: detail,
                        amount: money(draw.fromBank * (rateValue(draw.key, sell: true) ?? 0))
                    ))
                    if let projected = draw.bankWithoutRun {
                        let today = startKwh(draw.key) ?? 0
                        notes.append(bankNote(period: period, today: today, projected: projected,
                                              after: projected - draw.kwh))
                    }
                }
                if bought >= 0.05 {
                    let buyRate = rate(draw.key, sell: false)
                    let detail = String(
                        localized: "smartShift.breakdown.line.bought",
                        defaultValue: """
                        \(bought, format: .number.precision(.fractionLength(1))) kWh bought × \(buyRate)
                        """)
                    lines.append(CostLine(period: period,
                                          detail: detail,
                                          amount: money(bought * (rateValue(draw.key, sell: false) ?? 0))))
                }
            }
            return CostBreakdown(title: title, total: money(total), lines: lines, notes: notes)
        }

        /// Where the bank a run draws on stands now, at the projection end, and after the run.
        private func bankNote(period: String, today: Double, projected: Double, after: Double) -> String {
            let todaySigned = signedKwh(today)
            let projectedSigned = signedKwh(projected)
            let afterSigned = signedKwh(after)
            let date = shortDate(comparison.projectionEnd)
            if comparison.projectionEndsAtRateChange {
                return String(localized: "smartShift.breakdown.bankNote.rateChange",
                              defaultValue: """
                              \(period) bank is \(todaySigned) now, projecting \(projectedSigned) by \(date), \
                              when rates or plans change, \(afterSigned) after this charge.
                              """)
            }
            if let billingCycleEnd, comparison.projectionEnd == billingCycleEnd {
                return String(localized: "smartShift.breakdown.bankNote.billDate",
                              defaultValue: """
                              \(period) bank is \(todaySigned) now, projecting \(projectedSigned) by \(date) \
                              (bill date), \(afterSigned) after this charge.
                              """)
            }
            return String(localized: "smartShift.breakdown.bankNote.plain",
                          defaultValue: """
                          \(period) bank is \(todaySigned) now, projecting \(projectedSigned) by \(date), \
                          \(afterSigned) after this charge.
                          """)
        }

        func notes(forecast: ForecastAvailability) -> [SmartShiftVerdict.Note] {
            var notes: [SmartShiftVerdict.Note]
            switch forecast {
            case .none: notes = [.noForecast(usesHistory: comparison.usesHistory)]
            case .loading: notes = [.forecastState(checkingSolarNote)]
            case .unusable(let message): notes = [.forecastState(message)]
            case .automaticUnavailable(let message): notes = [.automaticForecast(message)]
            case .ready: notes = []
            }
            if comparison.hasUnobservedBalance { notes.append(.unobservedBalance) }
            return notes
        }
    }
}
