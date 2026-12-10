import Foundation
@testable import PWUsageCore
import Testing

@Suite("Car driving forecast settings")
struct CarDrivingSettingsTests {
    @Test("Omits driving keys when all driving settings are nil")
    func legacyCarEncodesFourKeysOnly() throws {
        let settings = CarLoadSettings(
            capacityKwh: 75,
            initialStateOfCharge: 20,
            targetStateOfCharge: 80,
            chargingLevel: .level2
        )
        let data = try JSONEncoder().encode(settings)
        let object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(Set(object.keys) == ["capacityKwh", "initialStateOfCharge", "targetStateOfCharge", "chargingLevel"])
    }

    @Test("Encodes explicit null when clearing efficiency alongside driving fields")
    func encodesExplicitNullForClearedEfficiency() throws {
        let settings = CarLoadSettings(
            capacityKwh: 75,
            initialStateOfCharge: 20,
            targetStateOfCharge: 80,
            chargingLevel: .level2,
            efficiencyMiPerKwh: nil,
            chargingEfficiency: 0.9,
            calendarTags: ["model_y"],
            isDefaultCalendarCar: true,
            comfortFloorPct: 20,
            dailyBaselineMiles: 12
        )
        let data = try JSONEncoder().encode(settings)
        let object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(object.keys.contains("efficiencyMiPerKwh"))
        #expect(object["efficiencyMiPerKwh"] is NSNull)
        #expect(object["comfortFloorPct"] as? Double == 20)
    }

    @Test("Encodes explicit null when clearing efficiency alone")
    func encodesExplicitNullWhenClearingEfficiencyAlone() throws {
        let settings = CarLoadSettings(
            capacityKwh: 75,
            initialStateOfCharge: 20,
            targetStateOfCharge: 80,
            chargingLevel: .level2,
            efficiencyMiPerKwh: nil,
            clearEfficiencyOnEncode: true
        )
        let data = try JSONEncoder().encode(settings)
        let object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(object.keys.contains("efficiencyMiPerKwh"))
        #expect(object["efficiencyMiPerKwh"] is NSNull)
    }

    @Test("Validates driving bounds on car drafts")
    func validatesDrivingBoundsOnDraft() {
        var draft = ProfileDraft.newCar()
        draft.carSettings?.efficiencyMiPerKwh = 3.5
        draft.carSettings?.comfortFloorPct = 20
        draft.carSettings?.chargingEfficiency = 0.9
        draft.carSettings?.dailyBaselineMiles = 15
        #expect(draft.isValid)

        var badEfficiency = draft
        badEfficiency.carSettings?.efficiencyMiPerKwh = 0.2
        #expect(!badEfficiency.isValid)

        var badStep = draft
        badStep.carSettings?.comfortFloorPct = 22
        #expect(!badStep.isValid)
    }
}
