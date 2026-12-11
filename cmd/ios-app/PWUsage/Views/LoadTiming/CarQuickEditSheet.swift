import PWUsageCore
import SwiftUI

/// A small sheet for how full the car is. It opens on the level the page shows, which can be an estimate
/// rather than the saved level. Each edit goes to the jobs store at once, which sends it in the background;
/// the page's plan is fetched again when the sheet closes, after those writes are answered, so the card
/// behind it changes then. Opening and closing it without touching a slider sends nothing.
struct CarQuickEditSheet: View {
    @ObservedObject var store: LoadProfileStore
    let carID: String
    @State private var model: CarChargeSheetModel
    @Environment(\.dismiss) private var dismiss

    init(store: LoadProfileStore, carID: String, shownCharge: Double?) {
        self.store = store
        self.carID = carID
        _model = State(initialValue: CarChargeSheetModel(shownCharge: shownCharge))
    }

    private var car: LoadProfile? {
        store.carProfiles.first { $0.id == carID }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let car, let settings = car.carSettings {
                        CarChargeRow(
                            title: "Current charge", value: model.currentLevel(saved: settings),
                            range: 0 ... 100, isEnabled: store.canEditCharge,
                            onChange: { setCurrent($0, for: car) })
                        if !store.canEditCharge {
                            Text("Synced from your car")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                        CarChargeRow(
                            // A fixed range keeps this thumb still while the top slider moves; the target
                            // never goes below the level on screen.
                            title: "Target charge", value: model.targetLevel(saved: settings),
                            range: 0 ... 100,
                            onChange: { setTarget($0, for: car, saved: settings) })
                    } else {
                        Text("Add a car in Manage Jobs to set its charge here.")
                            .foregroundStyle(.secondary)
                    }
                    SmartShiftJobsOfflineNote(store: store)
                }
                .padding(20)
            }
            .navigationTitle(car?.name ?? "Car")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .jobsErrorAlert(store)
        .presentationDetents([.height(340), .large])
        .presentationBackgroundInteraction(.disabled)
        .presentationDragIndicator(.visible)
    }

    private func setCurrent(_ value: Double, for car: LoadProfile) {
        let edit = model.editCurrent(to: value)
        try? store.updateCarCharge(id: car.id, current: edit.current, target: nil, shownCurrent: edit.shownCurrent)
    }

    private func setTarget(_ value: Double, for car: LoadProfile, saved: CarLoadSettings) {
        let edit = model.editTarget(to: value, saved: saved)
        try? store.updateCarCharge(
            id: car.id, current: edit.current, target: edit.target, shownCurrent: edit.shownCurrent)
    }
}

/// One charge level with −5 / +5 buttons and a slider that moves in 5% steps.
private struct CarChargeRow: View {
    let title: String
    let value: Double
    let range: ClosedRange<Double>
    var isEnabled = true
    let onChange: (Double) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title).font(.headline)
                Spacer()
                Text(value.formatted(.number.precision(.fractionLength(0))) + "%")
                    .font(.title3.weight(.bold))
                    .monospacedDigit()
            }
            controls
        }
        .disabled(!isEnabled)
    }

    private var controls: some View {
        HStack(spacing: 8) {
            stepButton(systemImage: "minus.circle.fill", label: "Decrease \(title.lowercased()) by 5 percent") {
                onChange(CarChargeSteps.steppedDown(value))
            }
            Slider(value: Binding(get: { value }, set: { onChange($0) }), in: range, step: CarChargeSteps.step)
                .accessibilityLabel(title)
                .accessibilityValue("\(value.formatted(.number.precision(.fractionLength(0)))) percent")
            stepButton(systemImage: "plus.circle.fill", label: "Increase \(title.lowercased()) by 5 percent") {
                onChange(CarChargeSteps.steppedUp(value))
            }
        }
    }

    private func stepButton(systemImage: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.title2)
                .frame(minWidth: 44, minHeight: 44)
        }
        .accessibilityLabel(label)
    }
}
