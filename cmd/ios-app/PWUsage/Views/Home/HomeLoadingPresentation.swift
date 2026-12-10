import Foundation

/// What one Home card shows: its real content, its waiting story, or a failure.
enum HomeCardPhase: Equatable {
    case waiting(isSlow: Bool)
    case broken
    case loaded
}

/// The part of an endpoint's state that decides a card's phase.
struct HomeEndpointStatus: Equatable {
    let hasResponse: Bool
    let wait: FreshReadingWait?
}

enum HomeCard: CaseIterable {
    case live, today, bill, smartShift

    var title: String {
        switch self {
        case .live:
            String(localized: "home.loading.cardTitle.live", defaultValue: "Live power")
        case .today:
            String(localized: "home.loading.cardTitle.today", defaultValue: "Today so far")
        case .bill:
            String(localized: "home.loading.cardTitle.bill", defaultValue: "Current Bill")
        case .smartShift:
            String(localized: "home.loading.cardTitle.smartShift", defaultValue: "Smart Shift")
        }
    }

    var waitingSymbol: String {
        switch self {
        case .live: "bolt.fill"
        case .today: "chart.bar.xaxis"
        case .bill: "dollarsign.circle"
        case .smartShift: "timer"
        }
    }

    var brokenSymbol: String {
        self == .live ? "bolt.slash.fill" : "exclamationmark.triangle"
    }

    /// These symbols have layers that light in turn; the others breathe.
    var usesVariableColor: Bool { self == .today || self == .bill }

    var storyLines: [String] {
        switch self {
        case .live: [
                String(localized: "home.loading.live.story.reachingPowerwall",
                       defaultValue: "Reaching your Powerwall…"),
                String(localized: "home.loading.live.story.checkingSolar", defaultValue: "Checking your solar…"),
                String(localized: "home.loading.live.story.readingGrid", defaultValue: "Reading the grid…")
            ]
        case .today: [
                String(localized: "home.loading.today.story.addingUpEnergy", defaultValue: "Adding up today’s energy…"),
                String(localized: "home.loading.today.story.countingKilowattHours",
                       defaultValue: "Counting kilowatt-hours…")
            ]
        case .bill: [
                String(localized: "home.loading.bill.story.estimatingBill", defaultValue: "Estimating your bill…"),
                String(localized: "home.loading.bill.story.applyingRatePlan", defaultValue: "Applying your rate plan…")
            ]
        case .smartShift: [
                String(localized: "home.loading.smartShift.story.checkingRatePeriods",
                       defaultValue: "Checking your rate periods…"),
                String(localized: "home.loading.smartShift.story.findingCheapestTimes",
                       defaultValue: "Finding the cheapest times…")
            ]
        }
    }

    var failureLine: String {
        switch self {
        case .live:
            String(localized: "home.loading.live.failure", defaultValue: "Couldn’t reach your Powerwall.")
        case .today:
            String(localized: "home.loading.today.failure", defaultValue: "Couldn’t load today’s energy.")
        case .bill:
            String(localized: "home.loading.bill.failure", defaultValue: "Couldn’t estimate your bill.")
        case .smartShift:
            String(localized: "home.loading.smartShift.failure", defaultValue: "Couldn’t check your rate periods.")
        }
    }
}

enum HomeLoadingPresentation {
    static let slowAfter: TimeInterval = 10
    static let lineInterval: TimeInterval = 2.4
    static var slowLine: String {
        String(localized: "home.loading.slowLine", defaultValue: "Taking longer than usual…")
    }

    static var retryHint: String {
        String(localized: "home.loading.retryHint", defaultValue: "Pull down to try again.")
    }

    static func phase(_ status: HomeEndpointStatus, now: Date) -> HomeCardPhase {
        guard let wait = status.wait else {
            return status.hasResponse ? .loaded : .waiting(isSlow: false)
        }
        if wait.hasFailed { return .broken }
        return .waiting(isSlow: now.timeIntervalSince(wait.since) >= slowAfter)
    }

    /// Combines two required endpoints: loaded only when both have loaded, broken if either failed.
    static func combinedPhase(_ first: HomeEndpointStatus, _ second: HomeEndpointStatus, now: Date) -> HomeCardPhase {
        let phases = [phase(first, now: now), phase(second, now: now)]
        if phases.allSatisfy({ $0 == .loaded }) { return .loaded }
        if phases.contains(.broken) { return .broken }
        return .waiting(isSlow: phases.contains(.waiting(isSlow: true)))
    }

    static func line(for card: HomeCard, phase: HomeCardPhase, now: Date) -> String {
        switch phase {
        case .waiting(isSlow: true): slowLine
        case .waiting(isSlow: false):
            card.storyLines[Int(now.timeIntervalSinceReferenceDate / lineInterval) % card.storyLines.count]
        case .broken: card.failureLine
        case .loaded: ""
        }
    }

    /// The flow the waiting Live card sizes itself from: the held reading's, whose
    /// shape most likely matches the one arriving, or else a balanced two-by-two
    /// sample, the shape most evenings and charging afternoons take.
    static func placeholderFlow(held: DashboardPresentation.PowerFlow?) -> DashboardPresentation.PowerFlow {
        held ?? DashboardPresentation.powerFlow(.init(
            solarPower: 2000, loadPower: 2500, batteryPower: 1000, gridPower: -500,
            sourceTime: .now, isUnavailable: false))
    }

    static func accessibilityLabel(for card: HomeCard, phase: HomeCardPhase) -> String {
        switch phase {
        case .waiting:
            let title = card.title
            return String(localized: "home.loading.accessibilityLabel.waiting", defaultValue: "\(title), loading")
        case .broken:
            let title = card.title
            let failure = card.failureLine
            let hint = retryHint
            return String(localized: "home.loading.accessibilityLabel.broken",
                          defaultValue: "\(title). \(failure) \(hint)")
        case .loaded:
            return card.title
        }
    }
}
