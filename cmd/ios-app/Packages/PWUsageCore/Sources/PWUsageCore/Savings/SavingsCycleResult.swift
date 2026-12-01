import Foundation

/// One billing cycle's `[start, end)` instants.
public struct SavingsCycle: Codable, Equatable, Sendable {
    public let start: Date
    public let end: Date

    public init(start: Date, end: Date) {
        self.start = start
        self.end = end
    }
}

/// Whether a stored day counted toward Savings, and if not, which rate plan was missing.
enum SavingsDayStatus: Equatable, Sendable {
    case counted
    case uncounted(missingRatePlan: Bool, missingFixedRatePlan: Bool)
}

/// A run of consecutive calendar days sharing one status, the cache form of a cycle's day statuses.
public struct SavingsDayStatusRun: Codable, Equatable, Sendable {
    public enum Status: String, Codable, Sendable {
        case counted, uncounted, noRatePlan, noFixedRatePlan, noPlans
    }

    public let first: String
    public let last: String
    public let status: Status
}

/// One priced billing cycle: the six scenario costs, the days it counted and each stored day's status.
/// The report needs only these, so a cycle priced once can be cached and reused.
public struct SavingsCycleResult: Codable, Equatable, Sendable {
    let start: Date
    let end: Date
    let costs: ScenarioCosts
    let daysWithData: Int
    let estimatedDays: Int
    let dayStatuses: [String: SavingsDayStatus]

    init(
        start: Date, end: Date, costs: ScenarioCosts, daysWithData: Int, estimatedDays: Int,
        dayStatuses: [String: SavingsDayStatus]
    ) {
        self.start = start
        self.end = end
        self.costs = costs
        self.daysWithData = daysWithData
        self.estimatedDays = estimatedDays
        self.dayStatuses = dayStatuses
    }

    private enum CodingKeys: String, CodingKey {
        case start, end, costs, daysWithData, estimatedDays, dayStatusRuns
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        start = try container.decode(Date.self, forKey: .start)
        end = try container.decode(Date.self, forKey: .end)
        costs = try container.decode(ScenarioCosts.self, forKey: .costs)
        daysWithData = try container.decode(Int.self, forKey: .daysWithData)
        estimatedDays = try container.decode(Int.self, forKey: .estimatedDays)
        let runs = try container.decode([SavingsDayStatusRun].self, forKey: .dayStatusRuns)
        var statuses: [String: SavingsDayStatus] = [:]
        for run in runs {
            guard run.first <= run.last else {
                throw DecodingError.dataCorruptedError(
                    forKey: .dayStatusRuns, in: container, debugDescription: "Day run ends before it starts"
                )
            }
            var day = run.first
            while day <= run.last {
                statuses[day] = Self.status(run.status)
                guard let next = Self.nextDay(day) else {
                    throw DecodingError.dataCorruptedError(
                        forKey: .dayStatusRuns, in: container, debugDescription: "Invalid day \(day)"
                    )
                }
                day = next
            }
        }
        dayStatuses = statuses
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(start, forKey: .start)
        try container.encode(end, forKey: .end)
        try container.encode(costs, forKey: .costs)
        try container.encode(daysWithData, forKey: .daysWithData)
        try container.encode(estimatedDays, forKey: .estimatedDays)
        try container.encode(dayStatusRuns, forKey: .dayStatusRuns)
    }

    /// The day statuses as runs of consecutive calendar days with one status, oldest first.
    var dayStatusRuns: [SavingsDayStatusRun] {
        var runs: [SavingsDayStatusRun] = []
        var open: SavingsDayStatusRun?
        for day in dayStatuses.keys.sorted() {
            guard let status = dayStatuses[day].map(Self.code) else { continue }
            if let current = open, current.status == status, Self.nextDay(current.last) == day {
                open = SavingsDayStatusRun(first: current.first, last: day, status: status)
                continue
            }
            if let current = open { runs.append(current) }
            open = SavingsDayStatusRun(first: day, last: day, status: status)
        }
        if let current = open { runs.append(current) }
        return runs
    }

    private static func code(_ status: SavingsDayStatus) -> SavingsDayStatusRun.Status {
        switch status {
        case .counted: .counted
        case .uncounted(false, false): .uncounted
        case .uncounted(true, false): .noRatePlan
        case .uncounted(false, true): .noFixedRatePlan
        case .uncounted(true, true): .noPlans
        }
    }

    private static func status(_ code: SavingsDayStatusRun.Status) -> SavingsDayStatus {
        switch code {
        case .counted: .counted
        case .uncounted: .uncounted(missingRatePlan: false, missingFixedRatePlan: false)
        case .noRatePlan: .uncounted(missingRatePlan: true, missingFixedRatePlan: false)
        case .noFixedRatePlan: .uncounted(missingRatePlan: false, missingFixedRatePlan: true)
        case .noPlans: .uncounted(missingRatePlan: true, missingFixedRatePlan: true)
        }
    }

    /// The calendar day after a YYYY-MM-DD day; time zones don't matter for calendar dates, so UTC is used.
    private static func nextDay(_ ymd: String) -> String? {
        guard let noon = RatePlanCalendarDays.parseYMD(ymd, in: .gmt),
              RatePlanCalendarDays.formatYMD(noon, in: .gmt) == ymd else { return nil }
        return RatePlanCalendarDays.formatYMD(noon.addingTimeInterval(86400), in: .gmt)
    }
}

/// A priced cycle with the battery carry after its last day.
public struct SavingsPricedCycle: Codable, Equatable, Sendable {
    public let result: SavingsCycleResult
    public let carry: SavingsBatteryCarry
}
