import Foundation

extension RatePlanHistoryPresentation {
    // MARK: Switch month

    /// `March 2025` for a `YYYY-MM` month.
    static func switchMonthLabel(_ month: String) -> String {
        guard let (year, index) = yearAndMonth(month) else { return month }
        return monthYearLabel(year: year, month: index, wide: true, rawInput: month)
    }

    // MARK: Dates

    /// `Nov 2023` from a `YYYY-MM-DD` day.
    static func monthYear(_ day: String) -> String {
        guard let (year, index) = yearAndMonth(day) else { return day }
        return monthYearLabel(year: year, month: index, wide: false, rawInput: day)
    }

    private static func monthYearLabel(year: Int, month: Int, wide: Bool, rawInput: String) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        guard let date = calendar.date(from: DateComponents(year: year, month: month, day: 1)) else {
            return rawInput
        }
        var format = wide
            ? Date.FormatStyle.dateTime.month(.wide).year()
            : Date.FormatStyle.dateTime.month(.abbreviated).year()
        format.timeZone = calendar.timeZone
        return date.formatted(format)
    }

    private static func yearAndMonth(_ text: String) -> (Int, Int)? {
        let parts = text.split(separator: "-")
        guard parts.count >= 2, let year = Int(parts[0]), let month = Int(parts[1]), (1 ... 12).contains(month) else {
            return nil
        }
        return (year, month)
    }
}
