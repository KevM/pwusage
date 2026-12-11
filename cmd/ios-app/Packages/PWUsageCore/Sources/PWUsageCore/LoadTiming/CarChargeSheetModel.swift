/// What the charge sheet shows and sends. The page can show a level the Job doesn't hold (an estimate
/// from the charge plan), so the sheet opens on that level and the first edit saves the person's pick
/// even when it equals the saved one. After that edit the saved level is what the page shows again.
public struct CarChargeSheetModel: Equatable, Sendable {
    /// The level the page showed when the sheet opened, if it wasn't the saved one.
    public let shownCharge: Double?
    public private(set) var hasEditedCurrent = false

    public init(shownCharge: Double?) {
        self.shownCharge = shownCharge.flatMap { $0.isFinite ? $0 : nil }
    }

    /// The current-charge slider's level: the shown level (snapped) until the first edit, then the saved one.
    public func currentLevel(saved: CarLoadSettings) -> Double {
        guard !hasEditedCurrent, let shownCharge else { return saved.initialStateOfCharge }
        return CarChargeSteps.snapped(shownCharge)
    }

    /// The target slider's level. It never sits below the current level.
    public func targetLevel(saved: CarLoadSettings) -> Double {
        max(saved.targetStateOfCharge, currentLevel(saved: saved))
    }

    /// The arguments for `LoadProfileStore.updateCarCharge` when the person picks a current level.
    public mutating func editCurrent(to value: Double) -> (current: Double, shownCurrent: Double?) {
        let shown = hasEditedCurrent ? nil : shownCharge
        hasEditedCurrent = true
        return (CarChargeSteps.snapped(value), shown)
    }

    /// The target to send: snapped, and never below the level on screen.
    public func editedTarget(_ value: Double, saved: CarLoadSettings) -> Double {
        max(CarChargeSteps.snapped(value), currentLevel(saved: saved))
    }

    /// The arguments for `LoadProfileStore.updateCarCharge` when the person drags the target. A target below
    /// the saved current level would be pulled back up to it and send nothing, so while the shown level is
    /// still untouched it goes along as the current level: the person asked for a charge from what they see.
    public mutating func editTarget(to value: Double, saved: CarLoadSettings) -> TargetEdit {
        let target = editedTarget(value, saved: saved)
        guard !hasEditedCurrent, let shownCharge, target < saved.initialStateOfCharge else {
            return TargetEdit(current: nil, target: target, shownCurrent: nil)
        }
        let current = editCurrent(to: shownCharge)
        return TargetEdit(current: current.current, target: target, shownCurrent: current.shownCurrent)
    }

    /// What `editTarget` asks the store to save.
    public struct TargetEdit: Equatable, Sendable {
        public let current: Double?
        public let target: Double
        public let shownCurrent: Double?
    }
}
