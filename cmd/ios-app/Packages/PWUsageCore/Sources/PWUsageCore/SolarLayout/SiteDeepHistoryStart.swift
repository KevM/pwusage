import Foundation

/// Where the user's load of older history starts, worked out from the server's onboarding. The
/// phone's ordinary sync already brings the last `syncedDays`, and the server's onboarding covers
/// the same year, so the walk starts below both: at that bound, or further back when the server
/// has already checked further. Days are site-local "yyyy-MM-dd".
public struct SiteDeepHistoryStart: Equatable, Sendable {
    /// The walk's cursor: every day from here to today needs no walking.
    public let oldestChecked: String
    /// The site's first possible day of data, when the server knows it.
    public let historyStart: String?

    public init(oldestChecked: String, historyStart: String?) {
        self.oldestChecked = oldestChecked
        self.historyStart = historyStart
    }

    public init(server: ServerSolarSystem?, today: String, syncedDays: Int, timeZone: TimeZone) {
        let bound = SiteLocalDays.adding(-syncedDays, to: today, timeZone: timeZone) ?? today
        let checked = server?.onboarding?.oldestChecked
        oldestChecked = checked.map { min($0, bound) } ?? bound
        historyStart = server?.onboarding?.historyStart
    }

    /// Nothing older is left: the history starts at or after the cursor.
    public var isComplete: Bool {
        historyStart.map { oldestChecked <= $0 } ?? false
    }
}
