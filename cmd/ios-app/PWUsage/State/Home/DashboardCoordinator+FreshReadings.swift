import Foundation

/// Home shows a reading only if it was fetched within `freshReadingLimit` when the
/// person arrives (launch, site switch, return from the background). Older ones stay
/// in memory for other screens, but Home waits for a fresh fetch instead.
extension DashboardCoordinator {
    static let freshReadingLimit: TimeInterval = 15 * 60

    /// `seenUntil` is when the person last had Home on screen. A reading Home was
    /// showing then counts its age from the later of its fetch and that time; one
    /// Home was holding was never seen, so it stays held until a fetch succeeds.
    func holdStaleReadings(at date: Date, seenUntil: Date? = nil) {
        func shownSince(_ lastSuccess: Date?, isHeld: Bool) -> Date? {
            guard let lastSuccess else { return nil }
            guard !isHeld, let seenUntil else { return isHeld ? nil : lastSuccess }
            return max(lastSuccess, seenUntil)
        }
        // A wait still loading keeps its start, so a glance away doesn't reset its slow line.
        func rehold(_ current: FreshReadingWait?, _ next: FreshReadingWait?) -> FreshReadingWait? {
            guard let current, !current.hasFailed, next != nil else { return next }
            return current
        }
        today.freshReadingWait = rehold(today.freshReadingWait, Self.wait(
            response: today.response,
            lastSuccess: shownSince(today.lastSuccess, isHeld: today.freshReadingWait != nil), at: date
        ))
        bill.freshReadingWait = rehold(bill.freshReadingWait, Self.wait(
            response: bill.response,
            lastSuccess: shownSince(bill.lastSuccess, isHeld: bill.freshReadingWait != nil), at: date
        ))
        power.freshReadingWait = rehold(power.freshReadingWait, Self.wait(
            response: power.response,
            lastSuccess: shownSince(power.lastSuccess, isHeld: power.freshReadingWait != nil), at: date
        ))
        if canFetchTariffs, activeTariffTimeline == nil {
            tariffs.freshReadingWait = rehold(tariffs.freshReadingWait, FreshReadingWait(since: date))
        } else {
            tariffs.freshReadingWait = nil
        }
    }

    /// A pull to refresh sends every failed card back to waiting.
    func retryFailedWaits(at date: Date) {
        if today.freshReadingWait?.hasFailed == true { today.freshReadingWait = FreshReadingWait(since: date) }
        if bill.freshReadingWait?.hasFailed == true { bill.freshReadingWait = FreshReadingWait(since: date) }
        if power.freshReadingWait?.hasFailed == true { power.freshReadingWait = FreshReadingWait(since: date) }
        if tariffs.freshReadingWait?.hasFailed == true { tariffs.freshReadingWait = FreshReadingWait(since: date) }
    }

    func markWaitFailed(_ endpoint: Endpoint) {
        switch endpoint {
        case .today: today.freshReadingWait?.hasFailed = true
        case .bill: bill.freshReadingWait?.hasFailed = true
        case .power: power.freshReadingWait?.hasFailed = true
        case .tariffs: tariffs.freshReadingWait?.hasFailed = true
        }
    }

    /// Whether this endpoint must be fetched now, whatever its cadence: Home is
    /// waiting on it and the wait has not failed. A failed wait returns to the
    /// normal cadence, so a dead connection is not retried on every poll.
    private static func awaitsFetch(_ wait: FreshReadingWait?) -> Bool {
        wait.map { !$0.hasFailed } ?? false
    }

    var todayAwaitsFetch: Bool { Self.awaitsFetch(today.freshReadingWait) }
    var billAwaitsFetch: Bool { Self.awaitsFetch(bill.freshReadingWait) }
    var powerAwaitsFetch: Bool { Self.awaitsFetch(power.freshReadingWait) }
    var tariffsAwaitsFetch: Bool { Self.awaitsFetch(tariffs.freshReadingWait) }

    private static func wait(response: (some Equatable)?, lastSuccess: Date?, at date: Date) -> FreshReadingWait? {
        guard response != nil, let lastSuccess,
              date.timeIntervalSince(lastSuccess) <= freshReadingLimit else {
            return FreshReadingWait(since: date)
        }
        return nil
    }
}
