import Foundation

/// The last Jobs list the server confirmed for each site, kept so the screen has something to show
/// before (or without) a network answer.
public struct SiteJobsCache: @unchecked Sendable {
    // UserDefaults is documented thread-safe; it just isn't annotated Sendable.
    private let userDefaults: UserDefaults

    public static func key(siteID: String) -> String { "pwusage.jobsCache.v1.\(siteID)" }

    public init(userDefaults: UserDefaults) {
        self.userDefaults = userDefaults
    }

    public func load(siteID: String) -> (jobs: [SiteJob], savedAt: Date)? {
        guard let data = userDefaults.data(forKey: Self.key(siteID: siteID)),
              let entry = try? JSONDecoder().decode(Entry.self, from: data) else { return nil }
        return (entry.jobs, entry.savedAt)
    }

    public func save(_ jobs: [SiteJob], siteID: String, at date: Date) {
        guard let data = try? JSONEncoder().encode(Entry(jobs: jobs, savedAt: date)) else { return }
        userDefaults.set(data, forKey: Self.key(siteID: siteID))
    }

    /// Forgets every site's saved list, such as at sign-out.
    public func removeAll() {
        let prefix = Self.key(siteID: "")
        for key in userDefaults.dictionaryRepresentation().keys where key.hasPrefix(prefix) {
            userDefaults.removeObject(forKey: key)
        }
    }

    private struct Entry: Codable {
        let jobs: [SiteJob]
        let savedAt: Date
    }
}
