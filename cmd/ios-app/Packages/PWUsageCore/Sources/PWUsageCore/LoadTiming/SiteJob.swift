#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// One Smart Shift Job as the web API sends it. Mirrors `SiteLoadProfile` in
/// `cmd/next-app/src/lib/smart-shift-jobs.ts`; JSON keys match the web's names.
public struct SiteJob: Codable, Equatable, Sendable {
    public var id: String
    public var name: String
    public var kind: LoadProfileKind
    public var energyKwh: Double
    public var durationHours: Double
    public var carSettings: CarLoadSettings?
    public var size: JobSize?
    public var actionVerb: String?
    public var symbol: String?
    public var sortOrder: Int

    public init(
        id: String, name: String, kind: LoadProfileKind, energyKwh: Double, durationHours: Double,
        carSettings: CarLoadSettings? = nil, size: JobSize? = nil, actionVerb: String? = nil,
        symbol: String? = nil, sortOrder: Int
    ) {
        self.id = id
        self.name = name
        self.kind = kind
        self.energyKwh = energyKwh
        self.durationHours = durationHours
        self.carSettings = carSettings
        self.size = size
        self.actionVerb = actionVerb
        self.symbol = symbol
        self.sortOrder = sortOrder
    }

    public var profile: LoadProfile {
        LoadProfile(
            id: id, name: name, kind: kind, energyKwh: energyKwh, durationHours: durationHours,
            carSettings: carSettings, size: size, actionVerb: actionVerb, symbol: symbol)
    }
}

/// Jobs in server order. Which one the page shows belongs to this phone (`JobPickStore`), not the server.
public struct SiteJobsSnapshot: Codable, Equatable, Sendable {
    public var profiles: [LoadProfile]

    public init(jobs: [SiteJob]) {
        profiles = jobs.sorted { $0.sortOrder < $1.sortOrder }.map(\.profile)
    }
}

/// The body of a `/api/site/[id]/jobs` response. `job` is set on create and on PATCH of one Job.
public struct SiteJobsResult: Decodable, Equatable, Sendable {
    public var jobs: [SiteJob]
    public var job: SiteJob?

    public init(jobs: [SiteJob], job: SiteJob? = nil) {
        self.jobs = jobs
        self.job = job
    }
}
