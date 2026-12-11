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

    // A saved level of 80 with an estimate of 40 on screen, and a target of 80.
    private let staleSaved = CarLoadSettings(
        capacityKwh: 75, initialStateOfCharge: 80, targetStateOfCharge: 80, chargingLevel: .level2)

    @Test("Dragging the target below the saved level sends the shown level with it")
    func targetBelowSavedSendsShownLevel() {
        var model = CarChargeSheetModel(shownCharge: 40)
        let edit = model.editTarget(to: 60, saved: staleSaved)
        #expect(edit.target == 60)
        #expect(edit.current == 40)
        #expect(edit.shownCurrent == 40)
        // The shown level is now the person's own, so the sheet follows the saved one again.
        var after = staleSaved
        after.initialStateOfCharge = 40
        #expect(model.currentLevel(saved: after) == 40)
    }

    @Test("A target at or above the saved level sends only the target")
    func targetAboveSavedSendsOnlyTarget() {
        var model = CarChargeSheetModel(shownCharge: 40)
        let edit = model.editTarget(to: 90, saved: staleSaved)
        #expect(edit.target == 90)
        #expect(edit.current == nil)
        #expect(edit.shownCurrent == nil)
    }

    @Test("Once the current level was edited, a lower target sends only the target")
    func targetAfterCurrentEditSendsOnlyTarget() {
        var model = CarChargeSheetModel(shownCharge: 40)
        _ = model.editCurrent(to: 50)
        var later = staleSaved
        later.initialStateOfCharge = 50
        let edit = model.editTarget(to: 60, saved: later)
        #expect(edit.target == 60)
        #expect(edit.current == nil)
    }

    @Test("With no shown level a lower target sends only the target")
    func targetWithoutShownLevel() {
        var model = CarChargeSheetModel(shownCharge: nil)
        let edit = model.editTarget(to: 60, saved: staleSaved)
        #expect(edit.current == nil)
    }
}
