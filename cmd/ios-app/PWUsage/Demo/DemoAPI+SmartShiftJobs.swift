import Foundation
import PWUsageCore

/// The demo's Jobs live in memory, seeded with the starters, so they reset with the session. Requests apply
/// with the reducer the app uses for optimistic edits; create and duplicate are done here, as the server does.
extension DemoAPI {
    func fetchJobs(siteID _: String) async throws -> [SiteJob] { demoJobs }

    func send(_ request: SiteJobRequest, siteID _: String) async throws -> SiteJobsResult {
        var snapshot = SiteJobsSnapshot(jobs: demoJobs)
        var touched = request.jobID
        switch request {
        case let .create(new):
            let profile = LoadProfile(
                id: UUID().uuidString, name: Self.trimmed(new.name), kind: new.kind,
                energyKwh: new.energyKwh, durationHours: new.durationHours, carSettings: new.carSettings,
                size: new.size, actionVerb: Self.trimmedOrNil(new.actionVerb), symbol: Self.trimmedOrNil(new.symbol))
            snapshot.profiles.append(profile)
            touched = profile.id
        case let .duplicate(id):
            guard let index = snapshot.profiles.firstIndex(where: { $0.id == id }) else {
                return SiteJobsResult(jobs: demoJobs, job: nil)
            }
            let original = snapshot.profiles[index]
            let copy = LoadProfile(
                id: UUID().uuidString, name: "\(original.name) copy", kind: original.kind,
                energyKwh: original.energyKwh, durationHours: original.durationHours,
                carSettings: original.carSettings, size: original.size, actionVerb: original.actionVerb,
                symbol: original.symbol)
            snapshot.profiles.insert(copy, at: index + 1)
            touched = copy.id
        default:
            snapshot = snapshot.applying(request)
        }
        demoJobs = Self.siteJobs(snapshot.profiles)
        return SiteJobsResult(jobs: demoJobs, job: touched.flatMap { id in demoJobs.first { $0.id == id } })
    }

    /// The demo's two cars, then the starters every home gets for everything else. Family SUV's trips need more
    /// than it holds, so it has a charge to plan; Commuter's don't.
    static func starterJobs() -> [SiteJob] {
        siteJobs([
            car(id: DemoCalendar.familyCarID, name: "Family SUV", capacityKwh: 75, level: 45, miPerKwh: 3),
            car(id: DemoCalendar.commuterID, name: "Commuter", capacityKwh: 60, level: 70, miPerKwh: 4)
        ] + LoadProfileDefaults.defaultProfiles.filter { $0.kind != .car })
    }

    private static func car(
        id: String, name: String, capacityKwh: Double, level: Double, miPerKwh: Double
    ) -> LoadProfile {
        let target = LoadProfileDefaults.carTargetSOC
        let energyKwh = (target - level) / 100 * capacityKwh
        return LoadProfile(
            id: id, name: name, kind: .car, energyKwh: energyKwh, durationHours: energyKwh / 9,
            carSettings: CarLoadSettings(
                capacityKwh: capacityKwh, initialStateOfCharge: level, targetStateOfCharge: target,
                chargingLevel: .level2, efficiencyMiPerKwh: miPerKwh))
    }

    /// The list as the server sends it: in order.
    private static func siteJobs(_ profiles: [LoadProfile]) -> [SiteJob] {
        profiles.enumerated().map { index, profile in
            SiteJob(
                id: profile.id, name: profile.name, kind: profile.kind, energyKwh: profile.energyKwh,
                durationHours: profile.durationHours, carSettings: profile.carSettings, size: profile.size,
                actionVerb: profile.actionVerb, symbol: profile.symbol, sortOrder: index)
        }
    }

    private static func trimmed(_ value: String) -> String {
        value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func trimmedOrNil(_ value: String?) -> String? {
        guard let value else { return nil }
        let trimmed = trimmed(value)
        return trimmed.isEmpty ? nil : trimmed
    }
}
