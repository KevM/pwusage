import PWUsageCore

/// The answer the title bar shows once the headline scrolls away, and the job it belongs to. Switching jobs
/// replaces one page with another, and the old page can disappear after the new one has set its answer, so a
/// page may clear only what is still its own.
struct SmartShiftBarAnswer: Equatable {
    private(set) var ownerJobID: String?
    private(set) var headline: String?

    /// The page for `jobID` has a headline to show.
    mutating func show(_ headline: String, for jobID: String) {
        ownerJobID = jobID
        self.headline = headline
    }

    /// The page for `jobID` is on screen, whatever its headline is so far. Words left by another job's page go.
    mutating func claim(for jobID: String) {
        guard ownerJobID != jobID else { return }
        ownerJobID = jobID
        headline = nil
    }

    /// The page for `jobID` is going away. True when the answer was its own and has been cleared.
    mutating func release(for jobID: String) -> Bool {
        guard ownerJobID == jobID else { return false }
        ownerJobID = nil
        headline = nil
        return true
    }
}

/// What to do with a reminder's link to a car. A link can arrive before the jobs have loaded, so it waits for
/// them rather than being lost, and is dropped only once the list is known and the job isn't in it.
enum SmartShiftReminderLink {
    enum Action: Equatable {
        case select
        case wait
        case drop
    }

    static func action(jobID: String, jobIDs: [String], loadState: JobsLoadState) -> Action {
        if jobIDs.contains(jobID) { return .select }
        switch loadState {
        case .loaded: return .drop
        case .loading, .showingCached, .failed: return .wait
        }
    }
}
