#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

public struct ProfileDraft: Identifiable, Equatable, Sendable {
    public var id: String?
    public var name: String
    public var kind: LoadProfileKind
    public var energyKwh: Double
    public var durationHours: Double
    public var carSettings: CarLoadSettings?
    public var size: JobSize?
    public var actionVerb: String?
    public var symbol: String?

    public var sheetID: String { id ?? (kind == .car ? "new-car" : "new-custom") }
    public var isValid: Bool {
        energyKwh.isFinite && energyKwh > 0 && durationHours.isFinite && durationHours > 0 &&
            !JobGlyphs.trimmedWhitespace(name).isEmpty &&
            JobGlyphs.trimmedWhitespace(name).utf16.count <= LoadProfile.maximumNameLength &&
            (kind != .car || carSettings.map {
                $0.capacityKwh.isFinite && $0.capacityKwh > 0 && $0.capacityKwh <= LoadProfile.maximumCarCapacityKwh &&
                    (0 ... 100).contains($0.initialStateOfCharge) &&
                    ($0.initialStateOfCharge ... 100).contains($0.targetStateOfCharge) &&
                    $0.hasValidDrivingSettings
            } == true)
    }

    public init(profile: LoadProfile) {
        id = profile.id
        name = profile.name
        kind = profile.kind
        energyKwh = profile.energyKwh
        durationHours = profile.durationHours
        carSettings = profile.carSettings
        size = profile.size
        actionVerb = profile.actionVerb
        symbol = JobGlyphs.symbol(for: profile)
    }

    /// A job that doesn't exist yet; the store assigns its id when it is saved.
    public init(name: String, kind: LoadProfileKind, energyKwh: Double, durationHours: Double,
                carSettings: CarLoadSettings? = nil, size: JobSize? = nil, actionVerb: String? = nil,
                symbol: String? = nil) {
        id = nil
        self.name = name
        self.kind = kind
        self.energyKwh = energyKwh
        self.durationHours = durationHours
        self.carSettings = carSettings
        self.size = size
        self.actionVerb = actionVerb
        self.symbol = symbol
    }

    public static func newCustom() -> ProfileDraft {
        ProfileDraft(name: "Custom job", kind: .custom, energyKwh: JobSize.medium.defaultEnergyKwh,
                     durationHours: JobSize.medium.defaultDurationHours, size: .medium, symbol: "slider.horizontal.3")
    }

    /// Show the same implicit single-car default as the calendar service, including older jobs.
    public func applyingCalendarDefault(among jobs: [LoadProfile]) -> ProfileDraft {
        guard kind == .car, carSettings?.isDefaultCalendarCar == nil,
              !jobs.contains(where: { $0.kind == .car && $0.id != id }) else { return self }
        var draft = self
        draft.carSettings?.isDefaultCalendarCar = true
        return draft
    }

    public static func newCar() -> ProfileDraft {
        let defaults = LoadProfileDefaults.self
        return ProfileDraft(
            name: "Car", kind: .car, energyKwh: defaults.carEnergyKwh, durationHours: defaults.carDurationHours,
            carSettings: CarLoadSettings(
                capacityKwh: defaults.carCapacityKwh, initialStateOfCharge: defaults.carInitialSOC,
                targetStateOfCharge: defaults.carTargetSOC, chargingLevel: defaults.carLevel),
            symbol: "car.fill")
    }

    /// Picking a size starts from that size's usual energy and hours; stepping either afterwards leaves it alone.
    public func applying(size: JobSize) -> ProfileDraft {
        var resized = self
        resized.size = size
        resized.energyKwh = size.defaultEnergyKwh
        resized.durationHours = size.defaultDurationHours
        return resized
    }

    /// Exact mode: the numbers stay as they are and no size applies, so they can be typed in directly.
    public func applyingExact() -> ProfileDraft {
        var exact = self
        exact.size = nil
        return exact
    }

    /// How far the Energy stepper moves: bigger sizes take bigger steps.
    public var energyStepKwh: Double { size?.energyStepKwh ?? 0.5 }

    public var editorTitle: String {
        guard id == nil else { return "Edit Job" }
        switch kind {
        case .car: return "New Car"
        case .appliance: return "New Job"
        case .custom: return "New Custom Job"
        }
    }

    public var newProfile: NewProfile {
        NewProfile(name: name, kind: kind, energyKwh: energyKwh, durationHours: durationHours,
                   carSettings: carSettings, size: size, actionVerb: actionVerb, symbol: symbol)
    }

    /// Whether closing the editor now would lose something the person typed.
    /// A value edited and put back is not a change, so the editor stays one
    /// swipe away unless there is genuinely something to discard.
    public func hasUnsavedChanges(from original: ProfileDraft) -> Bool { self != original }
}
