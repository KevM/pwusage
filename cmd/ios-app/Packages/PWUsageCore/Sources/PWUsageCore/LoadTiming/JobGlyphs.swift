#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// The glyphs a job can wear. Each is an SF Symbol name; a job with none saved shows its usual glyph.
public enum JobGlyphs {
    public static let gallery: [String] = [
        "car.fill", "bolt.car.fill", "ev.charger.fill", "bicycle", "scooter",
        "dishwasher.fill", "washer.fill", "dryer.fill", "oven.fill", "microwave.fill", "refrigerator.fill",
        "fork.knife", "flame.fill", "thermometer.sun.fill", "fan.fill",
        "drop.fill", "figure.pool.swim", "bathtub.fill", "shower.fill",
        "air.conditioner.horizontal.fill", "heater.vertical.fill", "lightbulb.fill",
        "powerplug.fill", "bolt.fill", "laptopcomputer", "tv.fill",
        "leaf.fill", "wrench.and.screwdriver.fill", "hammer.fill", "slider.horizontal.3"
    ]

    private static let starterSymbols: [String: String] = [
        "car": "car.fill", "dishwasher": "dishwasher.fill", "washer": "washer.fill",
        "dryer": "dryer.fill", "washer-dryer-combo": "washer.fill"
    ]

    public static func symbol(for profile: LoadProfile) -> String {
        if let raw = profile.symbol {
            let chosen = trimmedWhitespace(raw)
            if !chosen.isEmpty { return chosen }
        }
        if let starter = starterSymbols[profile.id] { return starter }
        switch profile.kind {
        case .car: return "car.fill"
        case .appliance: return "powerplug.fill"
        case .custom: return "slider.horizontal.3"
        }
    }

    static func trimmedWhitespace(_ value: String) -> String {
        #if canImport(FoundationEssentials)
            let scalars = value.unicodeScalars
            guard let start = scalars.firstIndex(where: { !$0.properties.isWhitespace }),
                  let end = scalars.lastIndex(where: { !$0.properties.isWhitespace }) else { return "" }
            return String(scalars[start ... end])
        #else
            return value.trimmingCharacters(in: .whitespacesAndNewlines)
        #endif
    }
}
