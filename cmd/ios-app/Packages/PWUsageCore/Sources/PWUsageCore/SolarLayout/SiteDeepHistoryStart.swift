import Foundation

/// Where the user's load of older history starts. The phone's ordinary sync brings the last
/// `syncedDays`, so the walk starts just below them. The server's onboarding cursor does not move
/// it: days the server checked beyond that bound are on the server, not on this phone, and the
/// walk is what brings them down. The server supplies the history start. Days are site-local
/// "yyyy-MM-dd".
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
        oldestChecked = SiteLocalDays.adding(-syncedDays, to: today, timeZone: timeZone) ?? today
        historyStart = server?.onboarding?.historyStart
    }

    /// Nothing older is left: the history starts at or after the cursor.
    public var isComplete: Bool {
        historyStart.map { oldestChecked <= $0 } ?? false
    }
}
