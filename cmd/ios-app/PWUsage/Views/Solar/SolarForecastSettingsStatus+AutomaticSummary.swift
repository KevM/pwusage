import Foundation
import PWUsageCore

extension SolarForecastSettingsStatus {
    /// Ordered lines for the settings sheet's automatic forecast section: source, panel faces,
    /// then confidence or the reason there is no layout yet. Empty when solar history is unavailable. The
    /// source's name comes from its registered descriptor.
    static func automaticSummary(
        response: MobileSolarLayoutResponse,
        source: SolarForecastProviderDescriptor?
    ) -> [String] {
        guard case .enabled(let location, let layout, let reason) = response else { return [] }
        var lines: [String] = []
        if let source {
            lines.append(String(localized: "solar.forecast.automaticSource",
                                defaultValue: "Automatic forecast from \(source.displayName)"))
        }
        if let layout {
            let faces = layout.planes.map { plane in
                // Pre-round half-up to one decimal before the FormatStyle, preserving the
                // former kilowatts() rounding.
                let kilowatts = (plane.dcKwp * 10).rounded() / 10
                return String(
                    localized: "solar.forecast.faceDescription",
                    defaultValue: """
                    \(compassName(plane.azimuth))-facing about \
                    \(kilowatts, format: .number.precision(.fractionLength(0 ... 1))) kW
                    """)
            }
            lines.append(String(
                localized: "solar.forecast.panelFaces",
                defaultValue: """
                \(layout.planes.count, format: .number.grouping(.never)) panel faces: \
                \(faces.joined(separator: ", "))
                """))
            lines.append(layout.confidence == .high
                ? String(localized: "solar.forecast.highConfidence", defaultValue: "High confidence")
                : String(localized: "solar.forecast.mediumConfidence", defaultValue: "Medium confidence"))
        } else if let reason {
            lines.append(sentence(for: reason))
        }
        if location?.source == .estimated {
            lines.append(String(localized: "solar.forecast.estimatedLocation",
                                defaultValue: "Your location is approximate"))
        }
        return lines
    }

    static func sentence(for reason: MobileSolarLayoutReason) -> String {
        switch reason {
        case .needsLocation:
            return String(localized: "solar.forecast.reason.needsLocation",
                          defaultValue: "Share your home location so we can work out which way your panels face.")
        case .pending:
            return String(localized: "solar.forecast.reason.pending",
                          defaultValue: "Waiting for your panel layout to be detected.")
        case .notEnoughHistory:
            return String(localized: "solar.forecast.reason.notEnoughHistory",
                          defaultValue: "We need about 6 weeks of solar history first")
        case .lowConfidence:
            return String(localized: "solar.forecast.reason.lowConfidence",
                          defaultValue: "Your production doesn't match a clear panel layout yet")
        }
    }

    /// Eight-point compass name for a bearing in degrees.
    static func compassName(_ azimuth: Double) -> String {
        let normalized = (azimuth.truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(dividingBy: 360)
        switch Int((normalized / 45).rounded()) % 8 {
        case 0: return String(localized: "solar.forecast.compass.north", defaultValue: "north")
        case 1: return String(localized: "solar.forecast.compass.northeast", defaultValue: "northeast")
        case 2: return String(localized: "solar.forecast.compass.east", defaultValue: "east")
        case 3: return String(localized: "solar.forecast.compass.southeast", defaultValue: "southeast")
        case 4: return String(localized: "solar.forecast.compass.south", defaultValue: "south")
        case 5: return String(localized: "solar.forecast.compass.southwest", defaultValue: "southwest")
        case 6: return String(localized: "solar.forecast.compass.west", defaultValue: "west")
        case 7: return String(localized: "solar.forecast.compass.northwest", defaultValue: "northwest")
        default:
            // The double remainder above normalizes into 0 ..< 360, so /45 rounded is 0...8
            // and % 8 lands in 0...7; anything else is unreachable.
            preconditionFailure("Eight-point compass index normalized to 0...7")
        }
    }

    /// One decimal, without a trailing `.0`. Pre-rounds half-up first, preserving the former
    /// `String(format:)` behavior.
    static func kilowatts(_ value: Double) -> String {
        let rounded = (value * 10).rounded() / 10
        return rounded.formatted(.number.precision(.fractionLength(0 ... 1)))
    }
}
