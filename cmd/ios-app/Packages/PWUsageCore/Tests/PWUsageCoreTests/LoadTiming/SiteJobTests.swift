import Foundation
@testable import PWUsageCore
import Testing

/// The server owns Jobs: the wire payload carries their order per row. Its selection flags are ignored.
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

    @Test("Decodes the web payload in server order and ignores its selection flags")
    func decodesWebPayload() throws {
        let result = try JSONDecoder().decode(SiteJobsResult.self, from: webPayload)
        let snapshot = SiteJobsSnapshot(jobs: result.jobs)

        #expect(snapshot.profiles.map(\.id) == ["car", "dishwasher"])
        #expect(snapshot.profiles.first?.carSettings?.capacityKwh == 60)
        #expect(SiteJobsSnapshot(jobs: []).profiles.isEmpty)
    }

    @Test("A Job no longer encodes the selection flags, and a cached copy that has them still decodes")
    func selectionFlagsAreNotEncoded() throws {
        let result = try JSONDecoder().decode(SiteJobsResult.self, from: webPayload)
        let encoded = try JSONEncoder().encode(result.jobs)
        let text = try #require(String(data: encoded, encoding: .utf8))
        #expect(!text.contains("isSelected"))
        #expect(!text.contains("isLastEv"))
        #expect(try JSONDecoder().decode([SiteJob].self, from: encoded) == result.jobs)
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
