@testable import PWUsageCore
import Testing

struct CarChargeSheetModelTests {
    private let saved = CarLoadSettings(
        capacityKwh: 75, initialStateOfCharge: 70, targetStateOfCharge: 80, chargingLevel: .level2)

    @Test("The slider starts at the shown level, snapped")
    func startsAtShownLevel() {
        #expect(CarChargeSheetModel(shownCharge: 57).currentLevel(saved: saved) == 55)
        #expect(CarChargeSheetModel(shownCharge: nil).currentLevel(saved: saved) == 70)
        #expect(CarChargeSheetModel(shownCharge: .nan).currentLevel(saved: saved) == 70)
    }

    @Test("After the first edit the slider follows the saved level")
    func followsSavedAfterEdit() {
        var model = CarChargeSheetModel(shownCharge: 55)
        let first = model.editCurrent(to: 62)
        #expect(first.current == 60)
        #expect(first.shownCurrent == 55)
        var later = saved
        later.initialStateOfCharge = 60
        #expect(model.currentLevel(saved: later) == 60)
        let second = model.editCurrent(to: 65)
        #expect(second.current == 65)
        #expect(second.shownCurrent == nil)
    }

    @Test("A target is never below the level on screen")
    func targetStaysAboveShown() {
        let model = CarChargeSheetModel(shownCharge: 85)
        #expect(model.editedTarget(80, saved: saved) == 85)
        #expect(model.targetLevel(saved: saved) == 85)
        #expect(CarChargeSheetModel(shownCharge: 55).editedTarget(77, saved: saved) == 75)
    }
}
