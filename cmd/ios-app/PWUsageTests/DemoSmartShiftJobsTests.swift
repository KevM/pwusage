import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Demo Smart Shift Jobs")
struct DemoSmartShiftJobsTests {
    @Test("The demo starts with the six starter Jobs")
    func startsWithStarters() async throws {
        let jobs = try await DemoAPI().fetchJobs(siteID: "demo")
        #expect(jobs.map(\.profile) == LoadProfileDefaults.defaultProfiles)
        #expect(jobs.count == 6)
    }

    @Test("Creating a Job answers with it and a list of seven, and a fresh demo is back to six")
    func createIsInMemoryOnly() async throws {
        let api = DemoAPI()
        let new = NewProfile(name: "Pool pump", kind: .appliance, energyKwh: 2, durationHours: 3)
        let result = try await api.send(.create(new), siteID: "demo")
        #expect(result.jobs.count == 7)
        #expect(result.job?.name == "Pool pump")
        #expect(result.jobs.last?.id == result.job?.id)
        #expect(try await api.fetchJobs(siteID: "demo").count == 7)
        #expect(try await DemoAPI().fetchJobs(siteID: "demo").count == 6)
    }

    @Test("Duplicating, selecting and deleting apply to the demo's list")
    func appliesRequests() async throws {
        let api = DemoAPI()
        let first = try #require(try await api.fetchJobs(siteID: "demo").first)
        let copy = try await api.send(.duplicate(id: first.id), siteID: "demo")
        #expect(copy.jobs.count == 7)
        #expect(copy.job?.name == "\(first.name) copy")
        #expect(copy.jobs[1].id == copy.job?.id)
        let selected = try await api.send(.select(id: first.id), siteID: "demo")
        #expect(selected.jobs.first(where: \.isSelected)?.id == first.id)
        let deleted = try await api.send(.delete(id: first.id), siteID: "demo")
        #expect(deleted.jobs.count == 6)
        #expect(!deleted.jobs.contains { $0.id == first.id })
    }
}
