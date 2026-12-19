#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

public enum LoadProfileKind: String, Codable, Equatable, Sendable {
    case car
    case appliance
    case custom
}

public enum CarChargingLevel: String, Codable, Equatable, Sendable {
    case level1
    case level2
}

public struct CarLoadSettings: Codable, Equatable, Sendable {
    public static let defaultChargingEfficiency = 0.9
    public static let defaultComfortFloorPct = 20.0
    public static let defaultDailyBaselineMiles = 0.0

    public var capacityKwh: Double
    public var initialStateOfCharge: Double
    public var targetStateOfCharge: Double
    public var chargingLevel: CarChargingLevel
    public var efficiencyMiPerKwh: Double?
    public var chargingEfficiency: Double?
    public var calendarTags: [String]?
    public var isDefaultCalendarCar: Bool?
    public var comfortFloorPct: Double?
    public var dailyBaselineMiles: Double?
    /// Transient flag so clearing `efficiencyMiPerKwh` alone still encodes `null` for the server merge.
    public var clearEfficiencyOnEncode: Bool

    public init(
        capacityKwh: Double,
        initialStateOfCharge: Double,
        targetStateOfCharge: Double,
        chargingLevel: CarChargingLevel,
        efficiencyMiPerKwh: Double? = nil,
        chargingEfficiency: Double? = nil,
        calendarTags: [String]? = nil,
        isDefaultCalendarCar: Bool? = nil,
        comfortFloorPct: Double? = nil,
        dailyBaselineMiles: Double? = nil,
        clearEfficiencyOnEncode: Bool = false
    ) {
        self.capacityKwh = capacityKwh
        self.initialStateOfCharge = initialStateOfCharge
        self.targetStateOfCharge = targetStateOfCharge
        self.chargingLevel = chargingLevel
        self.efficiencyMiPerKwh = efficiencyMiPerKwh
        self.chargingEfficiency = chargingEfficiency
        self.calendarTags = calendarTags
        self.isDefaultCalendarCar = isDefaultCalendarCar
        self.comfortFloorPct = comfortFloorPct
        self.dailyBaselineMiles = dailyBaselineMiles
        self.clearEfficiencyOnEncode = clearEfficiencyOnEncode
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        capacityKwh = try container.decode(Double.self, forKey: .capacityKwh)
        initialStateOfCharge = try container.decode(Double.self, forKey: .initialStateOfCharge)
        targetStateOfCharge = try container.decode(Double.self, forKey: .targetStateOfCharge)
        chargingLevel = try container.decode(CarChargingLevel.self, forKey: .chargingLevel)
        efficiencyMiPerKwh = try container.decodeIfPresent(Double.self, forKey: .efficiencyMiPerKwh)
        chargingEfficiency = try container.decodeIfPresent(Double.self, forKey: .chargingEfficiency)
        calendarTags = try container.decodeIfPresent([String].self, forKey: .calendarTags)
        isDefaultCalendarCar = try container.decodeIfPresent(Bool.self, forKey: .isDefaultCalendarCar)
        comfortFloorPct = try container.decodeIfPresent(Double.self, forKey: .comfortFloorPct)
        dailyBaselineMiles = try container.decodeIfPresent(Double.self, forKey: .dailyBaselineMiles)
        clearEfficiencyOnEncode = false
    }

    public var hasDrivingSettings: Bool {
        efficiencyMiPerKwh != nil || chargingEfficiency != nil || calendarTags != nil ||
            isDefaultCalendarCar != nil || comfortFloorPct != nil || dailyBaselineMiles != nil
    }

    public var hasValidDrivingSettings: Bool {
        let validEfficiency = efficiencyMiPerKwh.map {
            $0.isFinite && (CarDrivingUnits.minimumMiPerKwh ... CarDrivingUnits.maximumMiPerKwh).contains($0)
        } ?? true
        let validCharging = chargingEfficiency.map { $0.isFinite && (0.5 ... 1.0).contains($0) } ?? true
        let validTags = calendarTags.map {
            $0.count <= 10 && $0.allSatisfy(CarDrivingUnits.isNormalizedTag)
        } ?? true
        let validFloor = comfortFloorPct.map {
            $0.isFinite && (0.0 ... 90.0).contains($0) && $0.truncatingRemainder(dividingBy: 5.0) == 0
        } ?? true
        let validBaseline = dailyBaselineMiles.map { $0.isFinite && (0.0 ... 500.0).contains($0) } ?? true
        return validEfficiency && validCharging && validTags && validFloor && validBaseline
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(capacityKwh, forKey: .capacityKwh)
        try container.encode(initialStateOfCharge, forKey: .initialStateOfCharge)
        try container.encode(targetStateOfCharge, forKey: .targetStateOfCharge)
        try container.encode(chargingLevel, forKey: .chargingLevel)
        guard hasDrivingSettings || clearEfficiencyOnEncode else { return }
        // Send explicit null for cleared efficiency when driving settings are present
        // so server merge preserves clearing instead of keeping the prior value.
        if let efficiencyMiPerKwh {
            try container.encode(efficiencyMiPerKwh, forKey: .efficiencyMiPerKwh)
        } else {
            try container.encodeNil(forKey: .efficiencyMiPerKwh)
        }
        try container.encodeIfPresent(chargingEfficiency, forKey: .chargingEfficiency)
        try container.encodeIfPresent(calendarTags, forKey: .calendarTags)
        try container.encodeIfPresent(isDefaultCalendarCar, forKey: .isDefaultCalendarCar)
        try container.encodeIfPresent(comfortFloorPct, forKey: .comfortFloorPct)
        try container.encodeIfPresent(dailyBaselineMiles, forKey: .dailyBaselineMiles)
    }

    private enum CodingKeys: String, CodingKey {
        case capacityKwh
        case initialStateOfCharge
        case targetStateOfCharge
        case chargingLevel
        case efficiencyMiPerKwh
        case chargingEfficiency
        case calendarTags
        case isDefaultCalendarCar
        case comfortFloorPct
        case dailyBaselineMiles
    }
}

/// A rough size for a custom job, so it can be set by feel; bigger sizes take bigger steps.
public enum JobSize: String, Codable, CaseIterable, Equatable, Sendable {
    case small
    case medium
    case large

    public var title: String {
        switch self {
        case .small: "Small"
        case .medium: "Medium"
        case .large: "Large"
        }
    }

    public var defaultEnergyKwh: Double {
        switch self {
        case .small: 1.5
        case .medium: 6
        case .large: 20
        }
    }

    public var energyStepKwh: Double {
        switch self {
        case .small: 0.5
        case .medium: 1
        case .large: 5
        }
    }

    public var defaultDurationHours: Double {
        switch self {
        case .small: 1
        case .medium: 2
        case .large: 4
        }
    }
}

public struct LoadProfile: Codable, Equatable, Identifiable, Sendable {
    /// Validation ceiling for a car battery, set generously so real EVs fit and
    /// typos are rejected. It is not a forecast-horizon bound: the estimator
    /// searches to the end of tomorrow and can chart a run that finishes later.
    public static let maximumCarCapacityKwh = 200.0
    /// Longest job name, counted in UTF-16 units after trimming. Matches `MAXIMUM_JOB_NAME_LENGTH` on the web.
    public static let maximumNameLength = 120

    public let id: String
    public var name: String
    public let kind: LoadProfileKind
    public var energyKwh: Double
    public var durationHours: Double
    public var carSettings: CarLoadSettings?
    /// Custom jobs only; nil for jobs set with exact kWh and hours.
    public var size: JobSize?
    /// The word Smart Shift uses for starting this job ("Wash", "Heat"); nil falls back to the job's kind.
    public var actionVerb: String?
    /// An SF Symbol name picked from the glyph gallery; nil falls back to the job's usual glyph.
    public var symbol: String?

    public init(
        id: String, name: String, kind: LoadProfileKind, energyKwh: Double, durationHours: Double,
        carSettings: CarLoadSettings? = nil, size: JobSize? = nil, actionVerb: String? = nil,
        symbol: String? = nil
    ) {
        self.id = id
        self.name = name
        self.kind = kind
        self.energyKwh = energyKwh
        self.durationHours = durationHours
        self.carSettings = carSettings
        self.size = size
        self.actionVerb = actionVerb
        self.symbol = symbol
    }
}

/// Everything needed to add a job; the store assigns the id.
public struct NewProfile: Equatable, Sendable {
    public var name: String
    public var kind: LoadProfileKind
    public var energyKwh: Double
    public var durationHours: Double
    public var carSettings: CarLoadSettings?
    public var size: JobSize?
    public var actionVerb: String?
    public var symbol: String?

    public init(name: String, kind: LoadProfileKind, energyKwh: Double, durationHours: Double,
                carSettings: CarLoadSettings? = nil, size: JobSize? = nil, actionVerb: String? = nil,
                symbol: String? = nil) {
        self.name = name
        self.kind = kind
        self.energyKwh = energyKwh
        self.durationHours = durationHours
        self.carSettings = carSettings
        self.size = size
        self.actionVerb = actionVerb
        self.symbol = symbol
    }
}

/// An edit to a saved job. A nil name, car settings, size or verb leaves that field as it is.
public struct ProfileEdit: Equatable, Sendable {
    public var name: String?
    public var energyKwh: Double
    public var durationHours: Double
    public var carSettings: CarLoadSettings?
    public var size: JobSize?
    public var actionVerb: String?
    public var symbol: String?
    /// True when `size` should replace the saved one even if nil (turning a sized job back into an exact one).
    public var updatesSize: Bool

    public init(name: String? = nil, energyKwh: Double, durationHours: Double, carSettings: CarLoadSettings? = nil,
                size: JobSize? = nil, actionVerb: String? = nil, symbol: String? = nil, updatesSize: Bool = false) {
        self.name = name
        self.energyKwh = energyKwh
        self.durationHours = durationHours
        self.carSettings = carSettings
        self.size = size
        self.actionVerb = actionVerb
        self.symbol = symbol
        self.updatesSize = updatesSize
    }
}

public enum LoadProfileDefaults {
    public static let carCapacityKwh = 60.0
    public static let carInitialSOC = 20.0
    public static let carTargetSOC = 80.0
    public static let carLevel: CarChargingLevel = .level2
    public static let carEnergyKwh = 36.0
    public static let carDurationHours = 4.0
    public static let dishwasherKwh = 5.0
    public static let dishwasherHours = 2.0
    public static let washerKwh = 2.0
    public static let washerHours = 1.5
    public static let dryerKwh = 3.0
    public static let dryerHours = 1.0
    public static let comboKwh = 8.0
    public static let comboHours = 3.0
    public static let customExampleKwh = 20.0
    public static let customExampleHours = 4.0
    public static let customExampleID = "custom-example"

    public static let defaultProfiles: [LoadProfile] = [
        LoadProfile(
            id: "car", name: "Charge the car", kind: .car, energyKwh: carEnergyKwh,
            durationHours: carDurationHours,
            carSettings: CarLoadSettings(
                capacityKwh: carCapacityKwh, initialStateOfCharge: carInitialSOC,
                targetStateOfCharge: carTargetSOC, chargingLevel: carLevel,
                isDefaultCalendarCar: true)),
        LoadProfile(
            id: "dishwasher", name: "Wash the dishes", kind: .appliance, energyKwh: dishwasherKwh,
            durationHours: dishwasherHours, carSettings: nil),
        LoadProfile(
            id: "washer", name: "Wash the laundry", kind: .appliance, energyKwh: washerKwh,
            durationHours: washerHours, carSettings: nil),
        LoadProfile(
            id: "dryer", name: "Dry the laundry", kind: .appliance, energyKwh: dryerKwh,
            durationHours: dryerHours, carSettings: nil),
        LoadProfile(
            id: "washer-dryer-combo", name: "Wash and dry the laundry", kind: .appliance,
            energyKwh: comboKwh, durationHours: comboHours, carSettings: nil),
        LoadProfile(
            id: customExampleID, name: "Bake bread", kind: .custom,
            energyKwh: customExampleKwh, durationHours: customExampleHours, carSettings: nil)
    ]
}

public enum LoadProfileError: Error, Equatable, LocalizedError {
    case invalidProfile
    case profileNotFound

    public var errorDescription: String? {
        switch self {
        case .invalidProfile:
            return "Enter a name, and energy and duration greater than zero. "
                + "Check the car charge settings too."
        case .profileNotFound:
            return "That load profile is no longer available. Close and reopen load profiles."
        }
    }
}
