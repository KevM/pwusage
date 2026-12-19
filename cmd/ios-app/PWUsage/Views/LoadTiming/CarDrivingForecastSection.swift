import PWUsageCore
import SwiftUI

/// Calendar-driven driving forecast fields nested inside `ProfileEditorSheet` for EV jobs.
struct CarDrivingForecastSection: View {
    @Environment(\.locale) private var locale
    @Binding var settings: CarLoadSettings
    @State private var unit: EfficiencyUnit = .miPerKwh
    @State private var efficiencyText = ""
    @State private var tagsText = ""
    @State private var tagError: String?

    var body: some View {
        Section("Calendar Driving Forecast") {
            unitPicker
            efficiencyRow
            presetRow
            chargingEfficiencyStepper
            tagsField
            Toggle("Default car for untagged calendar events", isOn: defaultCarBinding)
            comfortFloorStepper
            dailyBaselineStepper
        }
        .onAppear(perform: syncFromSettings)
    }

    private var unitPicker: some View {
        Picker("Efficiency unit", selection: $unit) {
            ForEach(EfficiencyUnit.allCases, id: \.self) { option in
                Text(option.shortLabel).tag(option)
            }
        }
        .onChange(of: unit) { _, newUnit in
            guard let miPerKwh = settings.efficiencyMiPerKwh else {
                efficiencyText = ""
                return
            }
            let converted = CarDrivingUnits.fromMiPerKwh(miPerKwh, unit: newUnit)
            efficiencyText = formatNumber(converted, fractionDigits: newUnit.fractionDigits)
        }
    }

    private var efficiencyRow: some View {
        HStack {
            Text("Driving efficiency")
            Spacer(minLength: 8)
            TextField("Optional", text: $efficiencyText)
                .keyboardType(.decimalPad)
                .multilineTextAlignment(.trailing)
                .monospacedDigit()
                .frame(maxWidth: 96)
                .onChange(of: efficiencyText) { _, raw in
                    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                    if trimmed.isEmpty {
                        if settings.efficiencyMiPerKwh != nil {
                            settings.clearEfficiencyOnEncode = true
                        }
                        settings.efficiencyMiPerKwh = nil
                        return
                    }
                    if let numeric = Self.parseDecimal(trimmed, locale: locale),
                       let miPerKwh = CarDrivingUnits.toMiPerKwh(numeric, unit: unit) {
                        settings.efficiencyMiPerKwh = miPerKwh
                        settings.clearEfficiencyOnEncode = false
                    }
                }
            Text(unit.shortLabel).foregroundStyle(.secondary)
        }
    }

    private var presetRow: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(CarDrivingUnits.presets) { preset in
                    let display = formatNumber(
                        CarDrivingUnits.fromMiPerKwh(preset.efficiencyMiPerKwh, unit: unit),
                        fractionDigits: unit.fractionDigits
                    )
                    Button("\(preset.label) (~\(display))") {
                        settings.efficiencyMiPerKwh = preset.efficiencyMiPerKwh
                        settings.clearEfficiencyOnEncode = false
                        efficiencyText = display
                    }
                    .font(.caption)
                    .buttonStyle(.bordered)
                }
            }
        }
    }

    private var chargingEfficiencyStepper: some View {
        let pctBinding = Binding<Double>(
            get: { ((settings.chargingEfficiency ?? CarLoadSettings.defaultChargingEfficiency) * 100).rounded() },
            set: { settings.chargingEfficiency = min(1.0, max(0.5, $0 / 100.0)) }
        )
        return Stepper(value: pctBinding, in: 50 ... 100, step: 5) {
            HStack {
                Text("Charging efficiency")
                Spacer()
                Text("\(Int(pctBinding.wrappedValue))%")
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var tagsField: some View {
        VStack(alignment: .leading, spacing: 4) {
            TextField("Calendar #tags (e.g. #modely, #commute)", text: $tagsText)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .onChange(of: tagsText) { _, raw in
                    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                    if trimmed.isEmpty {
                        settings.calendarTags = []
                        tagError = nil
                    } else if let parsed = CarDrivingUnits.parseTags(from: trimmed) {
                        settings.calendarTags = parsed
                        tagError = nil
                    } else {
                        tagError = "Tags may use only letters, numbers, - and _."
                    }
                }
            if let tagError {
                Text(tagError).font(.caption).foregroundStyle(.red)
            }
        }
    }

    private var comfortFloorStepper: some View {
        let floorBinding = Binding<Double>(
            get: { settings.comfortFloorPct ?? CarLoadSettings.defaultComfortFloorPct },
            set: { settings.comfortFloorPct = $0 }
        )
        return Stepper(value: floorBinding, in: 0 ... 90, step: 5) {
            HStack {
                Text("Comfort floor")
                Spacer()
                Text("\(Int(floorBinding.wrappedValue))%")
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var dailyBaselineStepper: some View {
        let baselineBinding = Binding<Double>(
            get: { settings.dailyBaselineMiles ?? CarLoadSettings.defaultDailyBaselineMiles },
            set: { settings.dailyBaselineMiles = $0 }
        )
        return Stepper(value: baselineBinding, in: 0 ... 500, step: 5) {
            HStack {
                Text("Daily baseline miles")
                Spacer()
                Text("\(Int(baselineBinding.wrappedValue)) mi/day")
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
        }
    }

    private var defaultCarBinding: Binding<Bool> {
        Binding(
            get: { settings.isDefaultCalendarCar ?? false },
            set: { settings.isDefaultCalendarCar = $0 }
        )
    }

    private func syncFromSettings() {
        if let miPerKwh = settings.efficiencyMiPerKwh {
            efficiencyText = formatNumber(
                CarDrivingUnits.fromMiPerKwh(miPerKwh, unit: unit),
                fractionDigits: unit.fractionDigits
            )
        } else {
            efficiencyText = ""
        }
        tagsText = (settings.calendarTags ?? []).map { "#\($0)" }.joined(separator: " ")
    }

    private func formatNumber(_ value: Double, fractionDigits: Int) -> String {
        Self.formatDecimal(value, fractionDigits: fractionDigits, locale: locale)
    }

    static func formatDecimal(
        _ value: Double,
        fractionDigits: Int,
        locale: Locale = .current
    ) -> String {
        value.formatted(
            .number
                .grouping(.never)
                .precision(.fractionLength(0 ... fractionDigits))
                .locale(locale)
        )
    }

    static func parseDecimal(_ raw: String, locale: Locale = .current) -> Double? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let formatter = NumberFormatter()
        formatter.locale = locale
        formatter.numberStyle = .decimal
        formatter.usesGroupingSeparator = false
        if let number = formatter.number(from: trimmed) {
            return number.doubleValue
        }
        return Double(trimmed)
    }
}
