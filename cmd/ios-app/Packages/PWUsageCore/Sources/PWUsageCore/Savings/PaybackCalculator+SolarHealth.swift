import Foundation

extension PaybackCalculator {
    // periphery:ignore - read by PaybackCalculatorTests
    /// The yearly solar output decline as a fraction. Uses the Panel Health measurement when it has a
    /// confidence; otherwise the typical rate. Improving output counts as no decline.
    static func solarDecline(_ change: SolarHealthReport.ChangeOverTime?) -> (rate: Double, measured: Bool) {
        let measured = change.flatMap { $0.agingConfidence == nil ? nil : $0.agingPercentPerYear }
        return solarDecline(measuredAgingPercentPerYear: measured)
    }

    public static func compute(
        report: SavingsReport,
        costs: SystemCostsDTO,
        change: SolarHealthReport.ChangeOverTime?,
        timeZone: TimeZone,
        now: Date
    ) -> PaybackResult? {
        let measured = change.flatMap { $0.agingConfidence == nil ? nil : $0.agingPercentPerYear }
        return compute(
            report: report, costs: costs, measuredAgingPercentPerYear: measured,
            timeZone: timeZone, now: now
        )
    }
}
