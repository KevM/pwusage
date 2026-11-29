import Foundation
@testable import PWUsageCore
import Testing

/// The server owns Jobs: the wire payload carries order and selection per row,
/// and the snapshot derives the selected and last-EV Jobs the app shows.
@Suite("Site Jobs wire model")
struct SiteJobTests {
    private let webPayload = Data("""
    {"jobs":[
      {"id":"dishwasher","name":"Wash the dishes","kind":"appliance","energyKwh":5,"durationHours":2,
       "carSettings":null,"size":null,"actionVerb":null,"symbol":"dishwasher.fill","sortOrder":1,
       "isSelected":true,"isLastEv":false,"createdAt":"2026-11-28T00:00:00.000Z",
       "updatedAt":"2026-11-28T00:00:00.000Z"},
      {"id":"car","name":"Charge the car","kind":"car","energyKwh":40,"durationHours":4.9,
       "carSettings":{"capacityKwh":60,"initialStateOfCharge":20,"targetStateOfCharge":80,
       "chargingLevel":"level2"},"size":null,"actionVerb":null,"symbol":null,"sortOrder":0,
       "isSelected":false,"isLastEv":true}
    ]}
    """.utf8)

    @Test("Decodes the web payload in server order with selection derived from the rows")
    func decodesWebPayload() throws {
        let result = try JSONDecoder().decode(SiteJobsResult.self, from: webPayload)
        let snapshot = SiteJobsSnapshot(jobs: result.jobs)

        #expect(snapshot.profiles.map(\.id) == ["car", "dishwasher"])
        #expect(snapshot.selectedProfileID == "dishwasher")
        #expect(snapshot.lastEVProfileID == "car")
        #expect(snapshot.profiles.first?.carSettings?.capacityKwh == 60)
    }

    @Test("A snapshot with no selected row falls back to the first Job by sort order")
    func noSelectedRowFallsBackToFirst() throws {
        let result = try JSONDecoder().decode(SiteJobsResult.self, from: webPayload)
        let unselected = result.jobs.map { job -> SiteJob in
            var copy = job
            copy.isSelected = false
            return copy
        }
        #expect(SiteJobsSnapshot(jobs: unselected).selectedProfileID == "car")
        #expect(SiteJobsSnapshot(jobs: []).selectedProfileID == nil)
        #expect(SiteJobsSnapshot(jobs: []).lastEVProfileID == nil)
    }

    @Test("A job's profile carries the fields the app edits")
    func profileMirrorsJob() throws {
        let result = try JSONDecoder().decode(SiteJobsResult.self, from: webPayload)
        let car = try #require(result.jobs.first { $0.id == "car" })

        #expect(car.profile.name == "Charge the car")
        #expect(car.profile.kind == .car)
        #expect(car.profile.energyKwh == 40)
        #expect(car.profile.durationHours == 4.9)
        #expect(car.profile.carSettings?.targetStateOfCharge == 80)
    }

    @Test("A create or PATCH response decodes its single job alongside the list")
    func decodesSingleJobResponse() throws {
        let payload = Data("""
        {"jobs":[],"job":{"id":"pool","name":"Pool","kind":"custom","energyKwh":4,"durationHours":2,
         "carSettings":null,"size":"medium","actionVerb":"Heat","symbol":null,"sortOrder":2,
         "isSelected":false,"isLastEv":false}}
        """.utf8)
        let result = try JSONDecoder().decode(SiteJobsResult.self, from: payload)

        #expect(result.jobs.isEmpty)
        #expect(result.job?.size == .medium)
        #expect(result.job?.actionVerb == "Heat")
    }
}
