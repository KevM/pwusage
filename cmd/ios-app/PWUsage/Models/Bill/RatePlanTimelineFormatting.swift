import Foundation
import PWUsageCore

enum RatePlanTimelineFormatting {
    private static func utcCalendar() -> Calendar {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        return cal
    }

    static func parseYMD(_ ymd: String) -> Date? {
        let parts = ymd.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        let comps = DateComponents(year: parts[0], month: parts[1], day: parts[2])
        return utcCalendar().date(from: comps)
    }

    static func parseYMD(_ ymd: String, in timeZone: TimeZone) -> Date? {
        RatePlanCalendarDays.parseYMD(ymd, in: timeZone)
    }

    static func formatYMD(_ date: Date, in timeZone: TimeZone = TimeZone(secondsFromGMT: 0) ?? .gmt) -> String {
        RatePlanCalendarDays.formatYMD(date, in: timeZone)
    }

    static func displayDate(_ ymd: String, locale: Locale = .current) -> String {
        guard let date = parseYMD(ymd) else { return ymd }
        var style = Date.FormatStyle.dateTime.month(.abbreviated).day().year().locale(locale)
        style.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        return date.formatted(style)
    }

    static func displayRange(from startYMD: String, to endYMD: String?, locale: Locale = .current) -> String {
        let start = displayDate(startYMD, locale: locale)
        let end = endYMD.map { displayDate($0, locale: locale) }
            ?? String(localized: "bill.ratePlan.timeline.present", defaultValue: "Present", locale: locale)
        return String(localized: "bill.ratePlan.timeline.displayRange",
                      defaultValue: "\(start) – \(end)", locale: locale)
    }

    static func gapDescription(newer: TariffPeriodDTO, older: TariffPeriodDTO) -> String? {
        guard let olderEndYMD = older.effectiveTo,
              let olderEnd = parseYMD(olderEndYMD),
              let newerStart = parseYMD(newer.effectiveFrom) else {
            return nil
        }
        let cal = utcCalendar()
        guard let gapStart = cal.date(byAdding: .day, value: 1, to: olderEnd),
              let gapEnd = cal.date(byAdding: .day, value: -1, to: newerStart),
              gapStart <= gapEnd else {
            return nil
        }
        let range = displayRange(from: formatYMD(gapStart), to: formatYMD(gapEnd))
        return String(localized: "bill.ratePlan.timeline.gapDescription",
                      defaultValue: "\(range) · Uses nearest prior plan")
    }

    static func seasonMonthLabel(fromMonth: Int, toMonth: Int, locale: Locale = .current) -> String {
        let from = monthAbbreviation(fromMonth, locale: locale)
        let to = monthAbbreviation(toMonth, locale: locale)
        return String(localized: "bill.ratePlan.timeline.seasonMonths",
                      defaultValue: "\(from) – \(to)", locale: locale)
    }

    static func monthAbbreviation(_ month: Int, locale: Locale = .current) -> String {
        monthName(month, style: .abbreviated, locale: locale)
    }

    static func fullMonthName(_ month: Int, locale: Locale = .current) -> String {
        monthName(month, style: .wide, locale: locale)
    }

    private static func monthName(_ month: Int, style: Date.FormatStyle.Symbol.Month,
                                  locale: Locale) -> String {
        guard month >= 1, month <= 12,
              let date = utcCalendar().date(from: DateComponents(year: 2000, month: month, day: 1)) else {
            return month.formatted(.number.grouping(.never).precision(.fractionLength(0)).locale(locale))
        }
        var format = Date.FormatStyle.dateTime.month(style).locale(locale)
        format.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        return date.formatted(format)
    }

    static func slotTimeLabel(_ slot: Int, locale: Locale = .current) -> String {
        let normalized = ((slot % 48) + 48) % 48
        let hour24 = normalized / 2
        let minute = (normalized % 2) * 30
        guard let date = utcCalendar().date(
            from: DateComponents(year: 2000, month: 1, day: 1, hour: hour24, minute: minute)) else {
            return ""
        }
        var format = Date.FormatStyle(date: .omitted, time: .shortened, locale: locale)
        format.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        // Match the app's other time labels, which use a plain space before AM/PM.
        return date.formatted(format).replacingOccurrences(of: "\u{202F}", with: " ")
    }

    static func windowTimeLabel(_ window: TimePeriodWindowInput, locale: Locale = .current) -> String {
        let startSlot = window.fromHour * 2 + window.fromMinute / 30
        let endSlot = window.toHour == 24 ? 48 : window.toHour * 2 + window.toMinute / 30
        if startSlot == 0, endSlot == 48 || endSlot == 0 {
            return String(localized: "bill.ratePlan.timeline.allDay", defaultValue: "All day", locale: locale)
        }
        let start = slotTimeLabel(startSlot, locale: locale)
        let end = slotTimeLabel(endSlot, locale: locale)
        return String(localized: "bill.ratePlan.timeline.windowRange",
                      defaultValue: "\(start) – \(end)", locale: locale)
    }
}
