import Foundation
import PWUsageCore

/// A preview's private defaults suite, or a preview that stops rather than
/// reading and writing the app's real defaults.
enum PreviewDefaults {
    static func suite(_ name: String) -> UserDefaults {
        guard let defaults = UserDefaults(suiteName: name) else {
            preconditionFailure("Preview defaults suite '\(name)' could not be created")
        }
        defaults.removePersistentDomain(forName: name)
        return defaults
    }
}

/// A Jobs store for previews: the demo's starter Jobs, already saved, so the screen opens loaded
/// and edits go to the in-memory demo instead of a server.
@MainActor
enum PreviewJobs {
    static func store(siteID: String, defaults: UserDefaults) -> LoadProfileStore {
        let cache = SiteJobsCache(userDefaults: defaults)
        cache.save(DemoAPI.starterJobs(), siteID: siteID, at: Date())
        return LoadProfileStore(
            siteID: siteID, transport: DemoAPI(), cache: cache, picks: JobPickStore(userDefaults: defaults))
    }
}
