import Foundation
@testable import PWUsageCore
import Testing

/// Each Job mutation maps to one HTTP call. Keys that are not set stay absent
/// from the body, so the server leaves those fields alone.
@Suite("Site Job requests")
struct SiteJobRequestTests {
    /// Which keys a body carries, and which of those are an explicit null.
    private struct BodyKeys: Decodable {
        let present: Set<String>
        let nulls: Set<String>

        init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: AnyKey.self)
            present = Set(container.allKeys.map(\.stringValue))
            nulls = Set(try container.allKeys.filter { try container.decodeNil(forKey: $0) }.map(\.stringValue))
        }
    }

    private struct AnyKey: CodingKey {
        let stringValue: String
        let intValue: Int? = nil
        init?(stringValue: String) { self.stringValue = stringValue }
        init?(intValue: Int) { nil }
    }

    private func body(_ request: SiteJobRequest) throws -> Data {
        try #require(try request.body())
    }

    private func keys(_ request: SiteJobRequest) throws -> BodyKeys {
        try JSONDecoder().decode(BodyKeys.self, from: body(request))
    }

    private func object(_ request: SiteJobRequest) throws -> [String: Any] {
        try #require(try JSONSerialization.jsonObject(with: body(request)) as? [String: Any])
    }

    @Test("Create posts the full job with absent optionals written as null")
    func createBody() throws {
        let request = SiteJobRequest.create(
            NewProfile(name: "Pool", kind: .custom, energyKwh: 4, durationHours: 2, size: .medium))
        let json = try object(request)

        #expect(request.method == "POST")
        #expect(request.pathSuffix == "jobs")
        #expect(request.jobID == nil)
        #expect(!request.isOptimistic)
        #expect(json["name"] as? String == "Pool")
        #expect(json["kind"] as? String == "custom")
        #expect(json["energyKwh"] as? Double == 4)
        #expect(json["durationHours"] as? Double == 2)
        #expect(json["size"] as? String == "medium")
        let keys = try keys(request)
        #expect(keys.present == ["name", "kind", "energyKwh", "durationHours", "size",
                                 "carSettings", "actionVerb", "symbol"])
        #expect(keys.nulls == ["carSettings", "actionVerb", "symbol"])
    }

    @Test("Duplicate posts the source id")
    func duplicateBody() throws {
        let request = SiteJobRequest.duplicate(id: "car")
        #expect(request.method == "POST")
        #expect(request.pathSuffix == "jobs")
        #expect(request.jobID == nil)
        #expect(!request.isOptimistic)
        #expect(try object(request)["duplicateFromId"] as? String == "car")
        #expect(try keys(request).present == ["duplicateFromId"])
    }

    @Test("Update percent-encodes the id and only sends the keys it sets")
    func updateBody() throws {
        let request = SiteJobRequest.update(
            id: "a b", edit: ProfileEdit(energyKwh: 5, durationHours: 3, updatesSize: true))
        let json = try object(request)

        #expect(request.method == "PATCH")
        #expect(request.pathSuffix == "jobs/a%20b")
        #expect(request.jobID == "a b")
        #expect(request.isOptimistic)
        #expect(json["energyKwh"] as? Double == 5)
        #expect(json["durationHours"] as? Double == 3)
        let keys = try keys(request)
        #expect(keys.present == ["energyKwh", "durationHours", "size"])
        #expect(keys.nulls == ["size"])
    }

    @Test("Update without updatesSize leaves size out of the body")
    func updateWithoutSizeOmitsSize() throws {
        let request = SiteJobRequest.update(id: "pool", edit: ProfileEdit(name: "Pool", energyKwh: 4, durationHours: 2))
        #expect(try object(request)["name"] as? String == "Pool")
        #expect(try !keys(request).present.contains("size"))
    }

    @Test("Update sends a new size when updatesSize is set")
    func updateWithSize() throws {
        let request = SiteJobRequest.update(
            id: "pool", edit: ProfileEdit(energyKwh: 4, durationHours: 2, size: .large, updatesSize: true))
        #expect(try object(request)["size"] as? String == "large")
    }

    @Test("Quick edit sends only the charge bound it is given")
    func quickEditBody() throws {
        let request = SiteJobRequest.quickEditCharge(id: "car", current: 25, target: nil)
        let json = try object(request)

        #expect(request.method == "PATCH")
        #expect(request.pathSuffix == "jobs/car")
        #expect(request.jobID == "car")
        #expect(request.isOptimistic)
        #expect(try keys(request).present == ["quickEditCarCharge"])
        let charge = try #require(json["quickEditCarCharge"] as? [String: Any])
        #expect(charge.keys.sorted() == ["current"])
        #expect(charge["current"] as? Double == 25)
    }

    @Test("Delete has no body")
    func deleteBody() throws {
        let request = SiteJobRequest.delete(id: "car")
        #expect(request.method == "DELETE")
        #expect(request.pathSuffix == "jobs/car")
        #expect(request.jobID == "car")
        #expect(request.isOptimistic)
        #expect(try request.body() == nil)
    }

    @Test("Reorder sends the ids in order")
    func reorderBody() throws {
        let request = SiteJobRequest.reorder(orderedIDs: ["car", "dishwasher"])
        #expect(request.method == "PATCH")
        #expect(request.pathSuffix == "jobs")
        #expect(request.jobID == nil)
        #expect(request.isOptimistic)
        #expect(try object(request)["orderedIds"] as? [String] == ["car", "dishwasher"])
    }

    @Test("Select sends the chosen id")
    func selectBody() throws {
        let request = SiteJobRequest.select(id: "car")
        #expect(request.method == "PATCH")
        #expect(request.pathSuffix == "jobs")
        #expect(request.jobID == "car")
        #expect(request.isOptimistic)
        #expect(try object(request)["selectedId"] as? String == "car")
    }
}
