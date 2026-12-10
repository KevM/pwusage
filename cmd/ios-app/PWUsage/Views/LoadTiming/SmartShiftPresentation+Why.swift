import Foundation

/// Why the verdict recommends its start, and what each start draws on.
extension SmartShiftPresentation.Context {
    var why: String {
        if isNow { return whyNowIsBest() }
        let nowDraws = self.nowDraws
        let laterDraws = self.laterDraws
        let time = when(comparison.recommendedStart)
        let capitalizedTime = when(comparison.recommendedStart, capitalized: true)
        if case .nowUnsafe(let key) = comparison.safety {
            let period = name(key)
            let safetyEnd = shortDate(comparison.safetyEnd)
            let warning = String(
                localized: "smartShift.why.unsafeWarning",
                defaultValue: """
                Starting now would draw on your \(period) bank, which a cloudy week could leave \
                more than \(SmartShiftPresentation.shortfallKwh) kWh short by \(safetyEnd).
                """)
            guard let laterMain = laterDraws.max(by: { $0.kwh < $1.kwh }) else { return warning }
            let later = laterClause(laterMain, total: laterDraws.reduce(0) { $0 + $1.kwh },
                                    capitalizedTime: capitalizedTime)
            return String(localized: "smartShift.why.sentenceJoin",
                          defaultValue: "\(warning) \(later)")
        }
        guard let nowMain = nowDraws.max(by: { $0.kwh < $1.kwh }),
              let laterMain = laterDraws.max(by: { $0.kwh < $1.kwh }) else {
            return String(localized: "smartShift.why.costsLess",
                          defaultValue: "Starting \(time) costs less than starting now.")
        }
        if nowMain.key != laterMain.key {
            let first = nowClause(nowMain, crossesPeriods: nowDraws.count > 1)
            let second = laterClause(laterMain, total: laterDraws.reduce(0) { $0 + $1.kwh },
                                     capitalizedTime: capitalizedTime)
            return String(localized: "smartShift.why.sentenceJoin",
                          defaultValue: "\(first) \(second)")
        }
        // Both runs lean on the same period, so the saving comes from how the
        // energy splits: name the period starting now puts more into.
        let laterKwh = Dictionary(uniqueKeysWithValues: laterDraws.map { ($0.key, $0.kwh) })
        if let heavier = nowDraws
            .map({ (key: $0.key, extra: $0.kwh - (laterKwh[$0.key] ?? 0)) })
            .filter({ $0.extra > 0.000_001 })
            .max(by: { $0.extra < $1.extra })?.key {
            let period = name(heavier)
            let banked = SmartShiftPresentation.roundedKwh(startKwh(heavier) ?? 0)
            if banked > 0 {
                return String(localized: "smartShift.why.heavierBanked",
                              defaultValue: """
                              Starting now puts more of it in \(period), where you have \
                              \(banked, format: .number.grouping(.never)) kWh banked. \
                              Run \(time) so less of it lands there.
                              """)
            }
            return String(localized: "smartShift.why.heavierNoBank",
                          defaultValue: """
                          Starting now puts more of it in \(period), where you have no bank. \
                          Run \(time) so less of it lands there.
                          """)
        }
        return String(localized: "smartShift.why.costsLess",
                      defaultValue: "Starting \(time) costs less than starting now.")
    }

    private func whyNowIsBest() -> String {
        guard let key = periodKey(at: now) else { return "" }
        let period = name(key)
        // Priced, like the cost, against each bank at the projection end, not today's.
        let draws = nowDraws
        let total = draws.reduce(0) { $0 + $1.kwh }
        let covered = draws.reduce(0) { $0 + $1.fromBank }
        guard SmartShiftPresentation.roundedKwh(covered) > 0 else {
            return String(localized: "smartShift.why.isNow.noCoverage",
                          defaultValue: "It's \(period); this run is bought at the full rate.")
        }
        let coversAll = total <= 0 || covered >= total - 0.05
        let coversMost = !coversAll && covered / total >= 0.5
        if draws.count > 1 {
            if coversAll {
                return String(localized: "smartShift.why.isNow.banksCoverAll",
                              defaultValue: "It's \(period), and your banks cover all of this run.")
            }
            if coversMost {
                return String(localized: "smartShift.why.isNow.banksCoverMost",
                              defaultValue: "It's \(period), and your banks cover most of this run.")
            }
            return String(localized: "smartShift.why.isNow.banksCoverSome",
                          defaultValue: "It's \(period), and your banks cover some of this run.")
        }
        if coversAll {
            return String(localized: "smartShift.why.isNow.bankCoversAll",
                          defaultValue: "It's \(period), and your \(period) bank covers all of this run.")
        }
        if coversMost {
            return String(localized: "smartShift.why.isNow.bankCoversMost",
                          defaultValue: "It's \(period), and your \(period) bank covers most of this run.")
        }
        return String(localized: "smartShift.why.isNow.bankCoversSome",
                      defaultValue: "It's \(period), and your \(period) bank covers some of this run.")
    }

    /// Why starting now costs what it does: bought at the period's rate, or its bank's credit given up.
    private func nowClause(_ draw: SmartShiftPresentation.Draw, crossesPeriods: Bool) -> String {
        let period = name(draw.key)
        if draw.fromBank >= draw.kwh / 2 {
            let sellRate = rate(draw.key, sell: true)
            return String(localized: "smartShift.why.nowUsesBank",
                          defaultValue: """
                          Starting now uses your \(period) bank, giving up \(sellRate) in credit.
                          """)
        }
        if SmartShiftPresentation.roundedKwh(startKwh(draw.key) ?? 0) > 0 {
            return nowClauseBanked(draw, crossesPeriods: crossesPeriods)
        }
        return nowClauseNoBank(draw, crossesPeriods: crossesPeriods)
    }

    private func nowClauseBanked(_ draw: SmartShiftPresentation.Draw, crossesPeriods: Bool) -> String {
        let period = name(draw.key)
        let buyRate = rate(draw.key, sell: false)
        let banked = SmartShiftPresentation.roundedKwh(startKwh(draw.key) ?? 0)
        let mostlyBought = draw.fromBank > 0.05
        if crossesPeriods, mostlyBought {
            return String(localized: "smartShift.why.nowRunsIntoBankedMostly",
                          defaultValue: """
                          Starting now runs into \(period), where you have \
                          \(banked, format: .number.grouping(.never)) kWh banked, so most of it is \
                          bought at \(buyRate).
                          """)
        }
        if crossesPeriods {
            return String(localized: "smartShift.why.nowRunsIntoBanked",
                          defaultValue: """
                          Starting now runs into \(period), where you have \
                          \(banked, format: .number.grouping(.never)) kWh banked, so it's bought at \
                          \(buyRate).
                          """)
        }
        if mostlyBought {
            return String(localized: "smartShift.why.nowRunsDuringBankedMostly",
                          defaultValue: """
                          Starting now runs during \(period), where you have \
                          \(banked, format: .number.grouping(.never)) kWh banked, so most of it is \
                          bought at \(buyRate).
                          """)
        }
        return String(localized: "smartShift.why.nowRunsDuringBanked",
                      defaultValue: """
                      Starting now runs during \(period), where you have \
                      \(banked, format: .number.grouping(.never)) kWh banked, so it's bought at \
                      \(buyRate).
                      """)
    }

    private func nowClauseNoBank(_ draw: SmartShiftPresentation.Draw, crossesPeriods: Bool) -> String {
        let period = name(draw.key)
        let buyRate = rate(draw.key, sell: false)
        let mostlyBought = draw.fromBank > 0.05
        if crossesPeriods, mostlyBought {
            return String(localized: "smartShift.why.nowRunsIntoNoBankMostly",
                          defaultValue: """
                          Starting now runs into \(period), where you have no bank, so most of it is \
                          bought at \(buyRate).
                          """)
        }
        if crossesPeriods {
            return String(localized: "smartShift.why.nowRunsIntoNoBank",
                          defaultValue: """
                          Starting now runs into \(period), where you have no bank, so it's bought at \
                          \(buyRate).
                          """)
        }
        if mostlyBought {
            return String(localized: "smartShift.why.nowRunsDuringNoBankMostly",
                          defaultValue: """
                          Starting now runs during \(period), where you have no bank, so most of it is \
                          bought at \(buyRate).
                          """)
        }
        return String(localized: "smartShift.why.nowRunsDuringNoBank",
                      defaultValue: """
                      Starting now runs during \(period), where you have no bank, so it's bought at \
                      \(buyRate).
                      """)
    }

    /// What the later start uses instead. `capitalizedTime` opens the sentence. A bank larger than today's means the
    /// forecast expects solar to fill it before the run.
    private func laterClause(_ draw: SmartShiftPresentation.Draw, total: Double, capitalizedTime: String) -> String {
        let period = name(draw.key)
        let mostly = total > 0 && draw.kwh / total < 0.95
        if draw.fromBank < draw.kwh / 2 {
            let buyRate = rate(draw.key, sell: false)
            if mostly {
                return String(localized: "smartShift.why.laterBoughtMostly",
                              defaultValue: """
                              \(capitalizedTime) it's mostly bought at the \(period) rate of \(buyRate).
                              """)
            }
            return String(localized: "smartShift.why.laterBought",
                          defaultValue: """
                          \(capitalizedTime) it's bought at the \(period) rate of \(buyRate).
                          """)
        }
        let sellRate = rate(draw.key, sell: true)
        // A bank larger than today's is filled by projected solar across the
        // days to the projection end, not by tomorrow alone, so say where it stands then.
        if let projected = projectedBank(draw) {
            let projectedSigned = SmartShiftPresentation.signedKwh(projected)
            let date = shortDate(comparison.projectionEnd)
            if mostly {
                return String(localized: "smartShift.why.laterUsesBankMostlyProjected",
                              defaultValue: """
                              \(capitalizedTime) it mostly uses your \(period) bank, projected at \
                              \(projectedSigned) kWh by \(date), giving up \(sellRate) in credit.
                              """)
            }
            return String(localized: "smartShift.why.laterUsesBankProjected",
                          defaultValue: """
                          \(capitalizedTime) it uses your \(period) bank, projected at \(projectedSigned) kWh \
                          by \(date), giving up \(sellRate) in credit.
                          """)
        }
        if mostly {
            return String(localized: "smartShift.why.laterUsesBankMostly",
                          defaultValue: """
                          \(capitalizedTime) it mostly uses your \(period) bank, giving up \(sellRate) in credit.
                          """)
        }
        return String(localized: "smartShift.why.laterUsesBank",
                      defaultValue: """
                      \(capitalizedTime) it uses your \(period) bank, giving up \(sellRate) in credit.
                      """)
    }

    private func projectedBank(_ draw: SmartShiftPresentation.Draw) -> Double? {
        guard draw.fromBank > max(startKwh(draw.key) ?? 0, 0) + 0.5 else { return nil }
        return draw.bankWithoutRun
    }
}
