#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// A starting point for adding a job: a ready-made draft the person can still edit before saving.
public struct JobTemplate: Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let subtitle: String
    public let symbol: String
    public let draft: ProfileDraft
}

/// The starter list is data: adding a template is adding an entry here.
public enum JobTemplates {
    private typealias Defaults = LoadProfileDefaults

    public static let all: [JobTemplate] = [
        JobTemplate(id: "ev", title: "Electric car", subtitle: "Battery size, charge now and target",
                    symbol: "car.fill", draft: .newCar()),
        appliance(id: "dishwasher", symbol: "dishwasher.fill", draft: ProfileDraft(
            name: "Wash the dishes", kind: .appliance, energyKwh: Defaults.dishwasherKwh,
            durationHours: Defaults.dishwasherHours, symbol: "dishwasher.fill")),
        appliance(id: "washer", symbol: "washer.fill", draft: ProfileDraft(
            name: "Wash the laundry", kind: .appliance, energyKwh: Defaults.washerKwh,
            durationHours: Defaults.washerHours, symbol: "washer.fill")),
        appliance(id: "dryer", symbol: "dryer.fill", draft: ProfileDraft(
            name: "Dry the laundry", kind: .appliance, energyKwh: Defaults.dryerKwh,
            durationHours: Defaults.dryerHours, symbol: "dryer.fill")),
        appliance(id: "washer-dryer-combo", symbol: "washer.fill", draft: ProfileDraft(
            name: "Wash and dry the laundry", kind: .appliance, energyKwh: Defaults.comboKwh,
            durationHours: Defaults.comboHours, symbol: "washer.fill")),
        JobTemplate(id: "custom", title: "Custom job", subtitle: "Pick Small, Medium or Large",
                    symbol: "slider.horizontal.3", draft: .newCustom())
    ]

    private static func appliance(id: String, symbol: String, draft: ProfileDraft) -> JobTemplate {
        let energy = formatTenths(draft.energyKwh)
        let duration = formatTenths(draft.durationHours)
        return JobTemplate(id: id, title: draft.name, subtitle: "\(energy) kWh · \(duration) hr",
                           symbol: symbol, draft: draft)
    }

    private static func formatTenths(_ value: Double) -> String {
        #if canImport(FoundationEssentials)
            let rounded = (value * 10).rounded() / 10
            let whole = Int(rounded)
            return Double(whole) == rounded ? String(whole) : String(rounded)
        #else
            return value.formatted(.number.precision(.fractionLength(0 ... 1)))
        #endif
    }
}
