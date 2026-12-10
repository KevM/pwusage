import Foundation
import PWUsageCore

/// Display strings and emphasis flags for the Panel Health card and Potential vs actual caption.
struct SolarHealthScorePresentation: Equatable {
    struct DirectionRow: Equatable {
        let azimuth: Double
        let value: String
    }

    static var waitingForClearDays: String {
        String(localized: "solar.healthScore.waitingForClearDays",
               defaultValue: "Learning your system · waiting for clear days")
    }

    let headline: String
    let headlineDetail: String?
    let band: String
    let isEmphasized: Bool
    let efficiencyLabel: String
    let efficiencyValue: String
    let olderPanelsNote: String?
    let restartNote: String?
    let directionRows: [DirectionRow]
    let panelCheckPrompt: String?

    init(score: SolarHealthReport.HealthScore, locale: Locale = .current) {
        let percentStyle = FloatingPointFormatStyle<Double>.Percent.percent
            .precision(.fractionLength(0))
            .locale(locale)
        let numberStyle = IntegerFormatStyle<Int>.number.locale(locale)

        (headline, headlineDetail) = Self.makeHeadline(
            score: score,
            percentStyle: percentStyle,
            numberStyle: numberStyle,
            locale: locale)

        band = String(localized: "solar.healthScore.band",
                      defaultValue: "(±\(score.bandPercent / 100, format: percentStyle))",
                      locale: locale)
        isEmphasized = score.isBelowBand

        (efficiencyLabel, olderPanelsNote) = Self.makeEfficiencyLabel(score: score, locale: locale)
        efficiencyValue = Self.makeEfficiencyValue(
            score: score,
            percentStyle: percentStyle,
            numberStyle: numberStyle,
            locale: locale)

        restartNote = score.baseline.restartYear.map {
            String(localized: "solar.healthScore.restartNote",
                   defaultValue: "Baseline restarted when the \($0, format: .number.grouping(.never)) system was added",
                   locale: locale)
        }

        directionRows = Self.makeDirectionRows(score: score, percentStyle: percentStyle, locale: locale)

        panelCheckPrompt = score.isAboveHealthyRange
            ? String(localized: "solar.healthScore.panelCheckPrompt",
                     defaultValue: """
                     Your system makes more than its entered rating allows. \
                     Check the panel count and wattage.
                     """,
                     locale: locale)
            : nil
    }

    private static func makeEfficiencyLabel(
        score: SolarHealthReport.HealthScore,
        locale: Locale
    ) -> (String, String?) {
        switch (score.baseline.label, score.isProvisional) {
        case (.asNew, false):
            return (String(localized: "solar.healthScore.efficiencyLabel.asNew",
                           defaultValue: "When new", locale: locale), nil)
        case (.asNew, true):
            return (String(localized: "solar.healthScore.efficiencyLabel.asNewProvisional",
                           defaultValue: "When new (so far)", locale: locale), nil)
        case let (.firstYear(year), false):
            let note = String(localized: "solar.healthScore.olderPanelsNote",
                              defaultValue: "Older panels usually sit lower in this range.",
                              locale: locale)
            return (String(localized: "solar.healthScore.efficiencyLabel.firstYear",
                           defaultValue: "In \(year, format: .number.grouping(.never))",
                           locale: locale), note)
        case let (.firstYear(year), true):
            let note = String(localized: "solar.healthScore.olderPanelsNote",
                              defaultValue: "Older panels usually sit lower in this range.",
                              locale: locale)
            return (String(localized: "solar.healthScore.efficiencyLabel.firstYearProvisional",
                           defaultValue: """
                           In \(year, format: .number.grouping(.never)) (so far)
                           """,
                           locale: locale), note)
        }
    }

    /// "98% of new" or "98% of 2022", against the baseline the score was measured from. The
    /// baseline's own unit wording stays in PWUsageCore, so the two whole phrases live here.
    private static func percentHeadline(
        score: SolarHealthReport.HealthScore,
        percentStyle: FloatingPointFormatStyle<Double>.Percent,
        locale: Locale
    ) -> String {
        switch score.baseline.label {
        case .asNew:
            return String(localized: "solar.healthScore.percentOfNew",
                          defaultValue: "\(score.scoreVsNew, format: percentStyle) of new",
                          locale: locale)
        case let .firstYear(year):
            return String(localized: "solar.healthScore.percentOfYear",
                          defaultValue: """
                          \(score.scoreVsNew, format: percentStyle) \
                          of \(year, format: .number.grouping(.never))
                          """,
                          locale: locale)
        }
    }

    private static func makeHeadline(
        score: SolarHealthReport.HealthScore,
        percentStyle: FloatingPointFormatStyle<Double>.Percent,
        numberStyle: IntegerFormatStyle<Int>,
        locale: Locale
    ) -> (String, String?) {
        guard score.isProvisional else {
            return (percentHeadline(score: score, percentStyle: percentStyle, locale: locale), nil)
        }
        // Plural arg order is contractual — see catalog comment on solar.healthScore.progress.
        let progress = String(
            localized: "solar.healthScore.progress",
            defaultValue: """
            \(score.baseline.clearDays) \
            \(score.baseline.seasonsCovered, format: numberStyle) of \
            \(4, format: numberStyle) seasons · clear days
            """,
            locale: locale)
        if score.comparedMonths == 0 {
            return (String(localized: "solar.healthScore.learning",
                           defaultValue: "Learning your system", locale: locale), progress)
        }
        let headline = percentHeadline(score: score, percentStyle: percentStyle, locale: locale)
        let detail = String(localized: "solar.healthScore.learningProgress",
                            defaultValue: "Learning your system · \(progress)",
                            locale: locale)
        return (headline, detail)
    }

    private static func makeEfficiencyValue(
        score: SolarHealthReport.HealthScore,
        percentStyle: FloatingPointFormatStyle<Double>.Percent,
        numberStyle: IntegerFormatStyle<Int>,
        locale: Locale
    ) -> String {
        let nameplate = SolarSystemDetailsRows.kilowatts(score.nameplateKw, locale: locale)
        let low = Int((SolarHealthClassifier.healthyEfficiencyRange.lowerBound * 100).rounded())
        return String(
            localized: "solar.healthScore.efficiencyValue",
            defaultValue: """
            \(score.ratedEfficiency, format: percentStyle) of its \(nameplate) rating · \
            healthy range \(low, format: numberStyle)–\
            \(SolarHealthClassifier.healthyEfficiencyRange.upperBound, format: percentStyle)
            """,
            locale: locale)
    }

    private static func makeDirectionRows(
        score: SolarHealthReport.HealthScore,
        percentStyle: FloatingPointFormatStyle<Double>.Percent,
        locale: Locale
    ) -> [DirectionRow] {
        guard score.perDirection.count > 1 else { return [] }
        return score.perDirection.map { direction in
            let value: String
            switch score.baseline.label {
            case .asNew:
                value = String(localized: "solar.healthScore.percentOfNew",
                               defaultValue: "\(direction.factor, format: percentStyle) of new",
                               locale: locale)
            case let .firstYear(year):
                value = String(localized: "solar.healthScore.percentOfYear",
                               defaultValue: """
                               \(direction.factor, format: percentStyle) \
                               of \(year, format: .number.grouping(.never))
                               """,
                               locale: locale)
            }
            return DirectionRow(azimuth: direction.azimuth, value: value)
        }
    }

    static func potentialCaption(
        _ pva: SolarHealthReport.PotentialVsActual,
        locale: Locale = .current
    ) -> String {
        let kwhStyle = FloatingPointFormatStyle<Double>.number
            .precision(.fractionLength(1))
            .locale(locale)
        if pva.isAsNew {
            return String(localized: "solar.healthScore.potentialCaption.asNew",
                          defaultValue: """
                          As new, your system made about \(pva.expectedKwh, format: kwhStyle) kWh \
                          on a clear day like \(pva.day); yours made \(pva.actualKwh, format: kwhStyle) kWh.
                          """,
                          locale: locale)
        }
        return String(localized: "solar.healthScore.potentialCaption.expected",
                      defaultValue: """
                      Expected \(pva.expectedKwh, format: kwhStyle) kWh on a clear day like \
                      \(pva.day); yours made \(pva.actualKwh, format: kwhStyle) kWh.
                      """,
                      locale: locale)
    }
}
