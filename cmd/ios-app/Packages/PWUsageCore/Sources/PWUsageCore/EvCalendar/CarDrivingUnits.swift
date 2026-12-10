#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

public enum EfficiencyUnit: String, CaseIterable, Codable, Equatable, Sendable {
    case miPerKwh = "mi_per_kwh"
    case whPerMi = "wh_per_mi"
    case kmPerKwh = "km_per_kwh"
    case kwhPer100km = "kwh_per_100km"

    public var shortLabel: String {
        switch self {
        case .miPerKwh: "mi/kWh"
        case .whPerMi: "Wh/mi"
        case .kmPerKwh: "km/kWh"
        case .kwhPer100km: "kWh/100km"
        }
    }

    public var fractionDigits: Int {
        switch self {
        case .whPerMi: 0
        case .miPerKwh, .kmPerKwh, .kwhPer100km: 1
        }
    }
}

public struct EfficiencyPreset: Identifiable, Equatable, Sendable {
    public let id: String
    public let label: String
    public let efficiencyMiPerKwh: Double

    public init(id: String, label: String, efficiencyMiPerKwh: Double) {
        self.id = id
        self.label = label
        self.efficiencyMiPerKwh = efficiencyMiPerKwh
    }
}

public enum CarDrivingUnits {
    public static let kmPerMile = 1.609344
    public static let minimumMiPerKwh = 0.5
    public static let maximumMiPerKwh = 10.0

    public static let presets: [EfficiencyPreset] = [
        EfficiencyPreset(id: "sedan", label: "Sedan", efficiencyMiPerKwh: 3.8),
        EfficiencyPreset(id: "crossover", label: "Crossover", efficiencyMiPerKwh: 3.3),
        EfficiencyPreset(id: "suv_truck", label: "SUV / Truck", efficiencyMiPerKwh: 2.3)
    ]

    public static func fromMiPerKwh(_ miPerKwh: Double, unit: EfficiencyUnit) -> Double {
        guard miPerKwh.isFinite, miPerKwh > 0 else { return 0 }
        switch unit {
        case .miPerKwh: return miPerKwh
        case .whPerMi: return 1000.0 / miPerKwh
        case .kmPerKwh: return miPerKwh * kmPerMile
        case .kwhPer100km: return 100.0 / (miPerKwh * kmPerMile)
        }
    }

    public static func toMiPerKwh(_ value: Double, unit: EfficiencyUnit) -> Double? {
        guard value.isFinite, value > 0 else { return nil }
        let miPerKwh: Double
        switch unit {
        case .miPerKwh: miPerKwh = value
        case .whPerMi: miPerKwh = 1000.0 / value
        case .kmPerKwh: miPerKwh = value / kmPerMile
        case .kwhPer100km: miPerKwh = 100.0 / (value * kmPerMile)
        }
        guard miPerKwh.isFinite else { return nil }
        let rounded = (miPerKwh * 100).rounded() / 100
        guard rounded >= minimumMiPerKwh, rounded <= maximumMiPerKwh else { return nil }
        return rounded
    }

    public static func parseTags(from raw: String) -> [String]? {
        var tags: [String] = []
        let parts = raw.split { $0 == "," || $0.isWhitespace }
        for part in parts {
            let trimmed = part.trimmingCharacters(in: .whitespacesAndNewlines)
            let withoutHash = trimmed.hasPrefix("#") ? String(trimmed.dropFirst()) : trimmed
            let normalized = withoutHash.lowercased()
            guard !normalized.isEmpty, isNormalizedTag(normalized) else { return nil }
            if !tags.contains(normalized) { tags.append(normalized) }
        }
        guard tags.count <= 10 else { return nil }
        return tags
    }

    public static func isNormalizedTag(_ tag: String) -> Bool {
        !tag.isEmpty && tag.count <= 32 && tag.unicodeScalars.allSatisfy { scalar in
            (scalar >= "a" && scalar <= "z")
                || (scalar >= "0" && scalar <= "9")
                || scalar == "_" || scalar == "-"
        }
    }
}
