import Foundation

/// Which Smart Shift Job this phone shows for each site. The choice is local: it is never sent to the
/// server, so another phone or browser can pick a different Job for the same home.
public struct JobPickStore: @unchecked Sendable {
    // UserDefaults is documented thread-safe; it just isn't annotated Sendable.
    private let userDefaults: UserDefaults

    public static func key(siteID: String) -> String { "pwusage.smartShiftJob.v1.\(siteID)" }

    public init(userDefaults: UserDefaults) {
        self.userDefaults = userDefaults
    }

    public func pick(siteID: String) -> String? {
        userDefaults.string(forKey: Self.key(siteID: siteID))
    }

    public func save(_ jobID: String, siteID: String) {
        userDefaults.set(jobID, forKey: Self.key(siteID: siteID))
    }

    /// Forgets every site's pick, such as at sign-out.
    public func removeAll() {
        let prefix = Self.key(siteID: "")
        for key in userDefaults.dictionaryRepresentation().keys where key.hasPrefix(prefix) {
            userDefaults.removeObject(forKey: key)
        }
    }
}
