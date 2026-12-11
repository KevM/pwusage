#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

public struct EvChargeNotificationRequest: Equatable, Sendable {
    public let identifier: String
    public let cycleKey: String
    public let vehicleJobID: String
    public let fireDate: Date
    public let title: String
    public let body: String
    public let deepLinkURL: URL

    public init(
        identifier: String, cycleKey: String, vehicleJobID: String,
        fireDate: Date, title: String, body: String, deepLinkURL: URL
    ) {
        self.identifier = identifier
        self.cycleKey = cycleKey
        self.vehicleJobID = vehicleJobID
        self.fireDate = fireDate
        self.title = title
        self.body = body
        self.deepLinkURL = deepLinkURL
    }
}

/// Pure Phase 4 local-notification planner. Fires at most once per charge cycle when `D1` is within
/// 48 hours, respects site-local quiet hours, uses per-charge/day totals only (DPLA Attachment 6
/// §2.4), and builds a Smart Shift deep link (`pwusage://smart-shift?siteId=...&jobId=...`).
public enum EvChargeNotificationPlanner {
    public static let deadlineHorizonSeconds: TimeInterval = 48 * 3600
    public static let leadTimeSeconds: TimeInterval = 60 * 60
    public static let minimumLeadFromNowSeconds: TimeInterval = 60
    public static let defaultQuietStartHour = 22
    public static let defaultQuietEndHour = 7

    public static func smartShiftDeepLink(siteID: String, vehicleJobID: String) -> URL? {
        var components = URLComponents()
        components.scheme = "pwusage"
        components.host = "smart-shift"
        components.queryItems = [
            URLQueryItem(name: "siteId", value: siteID),
            URLQueryItem(name: "jobId", value: vehicleJobID)
        ]
        return components.url
    }

    public static func planNotifications(
        siteID: String,
        forecast: EvCalendarForecast,
        now: Date,
        deliveredCycleKeys: Set<String>,
        quietStartHour: Int = defaultQuietStartHour,
        quietEndHour: Int = defaultQuietEndHour,
        locale: Locale = .current
    ) -> [EvChargeNotificationRequest] {
        guard forecast.hasCalendars else { return [] }
        let timeZone = TimeZone(identifier: forecast.timeZone) ?? .gmt
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone

        var requests: [EvChargeNotificationRequest] = []
        for vehicle in forecast.vehicles {
            let ctx = PlanningContext(
                siteID: siteID,
                forecast: forecast,
                now: now,
                calendar: calendar,
                timeZone: timeZone,
                locale: locale,
                deliveredCycleKeys: deliveredCycleKeys,
                quietHours: (quietStartHour, quietEndHour)
            )
            guard let request = makeRequest(vehicle: vehicle, context: ctx) else { continue }
            requests.append(request)
        }
        return requests
    }

    private struct PlanningContext {
        let siteID: String
        let forecast: EvCalendarForecast
        let now: Date
        let calendar: Calendar
        let timeZone: TimeZone
        let locale: Locale
        let deliveredCycleKeys: Set<String>
        let quietHours: (start: Int, end: Int)
    }

    private static func makeRequest(
        vehicle: EvVehicleChargePlan,
        context: PlanningContext
    ) -> EvChargeNotificationRequest? {
        guard let charge = vehicle.charge1,
              let startAt = parseISO(charge.startAt),
              let endAt = parseISO(charge.endAt),
              let deadlineAt = parseISO(charge.deadlineAt),
              let deepLink = smartShiftDeepLink(siteID: context.siteID, vehicleJobID: vehicle.vehicleJobId)
        else { return nil }

        let timeUntilDeadline = deadlineAt.timeIntervalSince(context.now)
        guard timeUntilDeadline > 0, timeUntilDeadline <= deadlineHorizonSeconds else { return nil }

        let deadlineKey = cycleDeadlineKey(deadlineAt, calendar: context.calendar)
        let cycleKey = "\(context.siteID):\(vehicle.vehicleJobId):\(deadlineKey)"
        guard !context.deliveredCycleKeys.contains(cycleKey) else { return nil }

        let sessionDuration = max(0, endAt.timeIntervalSince(startAt))
        let latestFeasibleStart = min(deadlineAt, deadlineAt.addingTimeInterval(-sessionDuration))
        // Keep reminders at or before the priced session's start so quiet-hours deferral never
        // advertises the original off-peak savings after that tariff window has passed.
        let latestPricedFireDate = min(startAt, latestFeasibleStart)
        let preferred = max(
            context.now.addingTimeInterval(minimumLeadFromNowSeconds),
            startAt.addingTimeInterval(-leadTimeSeconds)
        )
        let adjusted = adjustForQuietHours(
            preferred,
            latestFireDate: latestPricedFireDate,
            context: context
        )
        guard let fireDate = adjusted, fireDate <= latestPricedFireDate, fireDate < deadlineAt else { return nil }

        let body = makeBody(
            vehicle: vehicle, charge: charge, startAt: startAt, fireDate: fireDate, context: context
        )

        return EvChargeNotificationRequest(
            identifier: "ev-charge-\(context.siteID)-\(vehicle.vehicleJobId)",
            cycleKey: cycleKey,
            vehicleJobID: vehicle.vehicleJobId,
            fireDate: fireDate,
            title: "\(vehicle.vehicleName): good time to charge",
            body: body,
            deepLinkURL: deepLink
        )
    }

    private static func adjustForQuietHours(
        _ target: Date,
        latestFireDate: Date,
        context: PlanningContext
    ) -> Date? {
        let calendar = context.calendar
        let quietHours = context.quietHours
        let hour = calendar.component(.hour, from: target)
        let inQuiet = quietHours.start > quietHours.end
            ? (hour >= quietHours.start || hour < quietHours.end)
            : (hour >= quietHours.start && hour < quietHours.end)
        guard inQuiet else { return target }

        let minAllowed = context.now.addingTimeInterval(minimumLeadFromNowSeconds)
        // Prefer nudging just before quiet hours start on the same evening.
        let beforeHour = max(0, quietHours.start - 1)
        if let beforeQuiet = calendar.date(bySettingHour: beforeHour, minute: 0, second: 0, of: target) {
            let eveningCandidate = hour < quietHours.end
                ? (calendar.date(byAdding: .day, value: -1, to: beforeQuiet) ?? beforeQuiet)
                : beforeQuiet
            if eveningCandidate >= minAllowed, eveningCandidate <= latestFireDate {
                return eveningCandidate
            }
        }
        // Otherwise wait until quiet hours end, only if enough charging time still remains.
        if let morning = calendar.date(bySettingHour: quietHours.end, minute: 0, second: 0, of: target) {
            let wakeCandidate = hour >= quietHours.start
                ? (calendar.date(byAdding: .day, value: 1, to: morning) ?? morning)
                : morning
            if wakeCandidate >= minAllowed, wakeCandidate <= latestFireDate {
                return wakeCandidate
            }
        }
        return nil
    }

    private static func makeBody(
        vehicle _: EvVehicleChargePlan,
        charge: EvPlannedChargeSession,
        startAt: Date,
        fireDate: Date,
        context: PlanningContext
    ) -> String {
        let targetPct = Int(charge.toSocPct.rounded())
        let whenPhrase = formatStartPhrase(startAt: startAt, fireDate: fireDate, context: context)

        if charge.estimatedSavings >= 0.25 {
            let savingsText = formatMoney(
                charge.estimatedSavings,
                currencyCode: context.forecast.currencyCode,
                locale: context.locale
            )
            return "Plug in \(whenPhrase) to charge to \(targetPct)% and save about \(savingsText)."
        }
        return "Plug in \(whenPhrase) to charge to \(targetPct)% (\(charge.periodName))."
    }

    private static func formatStartPhrase(
        startAt: Date,
        fireDate: Date,
        context: PlanningContext
    ) -> String {
        guard fireDate < startAt else { return "now" }
        let timeStr = formatClock(startAt, timeZone: context.timeZone, locale: context.locale)
        if context.calendar.isDate(startAt, inSameDayAs: fireDate) {
            return "at \(timeStr)"
        }
        if let tomorrow = context.calendar.date(byAdding: .day, value: 1, to: fireDate),
           context.calendar.isDate(startAt, inSameDayAs: tomorrow) {
            return "tomorrow at \(timeStr)"
        }
        return "at \(timeStr)"
    }

    private static func cycleDeadlineKey(_ date: Date, calendar: Calendar) -> String {
        let comps = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
        let year = comps.year ?? 0
        let month = comps.month ?? 0
        let day = comps.day ?? 0
        let hour = comps.hour ?? 0
        let minute = comps.minute ?? 0
        return "\(pad4(year))-\(pad2(month))-\(pad2(day))T\(pad2(hour)):\(pad2(minute))"
    }

    private static func formatClock(_ date: Date, timeZone: TimeZone, locale: Locale) -> String {
        var style = Date.FormatStyle(date: .omitted, time: .shortened, locale: locale)
        style.timeZone = timeZone
        return style.format(date)
    }

    private static func formatMoney(_ amount: Double, currencyCode: String, locale: Locale) -> String {
        amount.formatted(.currency(code: currencyCode.uppercased()).locale(locale))
    }

    static func parseISO(_ value: String) -> Date? {
        let withFractional = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        if let parsed = try? withFractional.parse(value) { return parsed }
        return try? Date.ISO8601FormatStyle(includingFractionalSeconds: false).parse(value)
    }

    private static func pad2(_ value: Int) -> String {
        value < 10 ? "0\(value)" : "\(value)"
    }

    private static func pad4(_ value: Int) -> String {
        if value >= 1000 { return "\(value)" }
        if value >= 100 { return "0\(value)" }
        if value >= 10 { return "00\(value)" }
        return "000\(value)"
    }
}
