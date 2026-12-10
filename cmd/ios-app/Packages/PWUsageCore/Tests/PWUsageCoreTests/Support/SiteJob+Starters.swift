@testable import PWUsageCore

extension SiteJob {
    /// The six starter Jobs as the server would return them.
    static func starters() -> [SiteJob] {
        LoadProfileDefaults.defaultProfiles.enumerated().map { index, profile in
            SiteJob(
                id: profile.id, name: profile.name, kind: profile.kind, energyKwh: profile.energyKwh,
                durationHours: profile.durationHours, carSettings: profile.carSettings, size: profile.size,
                actionVerb: profile.actionVerb, symbol: profile.symbol, sortOrder: index)
        }
    }
}
