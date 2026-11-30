import Foundation

// Wire types for the server's per-site solar setup body (`/api/mobile/solar-system`). Unknown keys
// are ignored, so the server can add fields without breaking older builds.

/// The server's solar setup for one site: onboarding progress, the stored location and layout, the
/// history it holds, and the presentation it has already worked out.
public struct ServerSolarSystem: Decodable, Equatable, Sendable {
    public let onboarding: ServerOnboardingRow?
    public let solarLayout: ServerSolarLayoutRow?
    public let storedHistory: ServerStoredHistory?
    public let presentation: ServerSolarPresentation
}

/// The flat body returned by a solar-system write: the system fields at the top level, plus what
/// the server applied and what it rejected.
public struct ServerSolarImport: Decodable, Equatable, Sendable {
    public struct Applied: Decodable, Equatable, Sendable {
        public let location: Bool
        public let manualLayout: Bool
        public let result: Bool
    }

    public struct Rejected: Decodable, Equatable, Sendable {
        public let location: String?
        public let manualLayout: String?
        public let result: String?

        public init(location: String? = nil, manualLayout: String? = nil, result: String? = nil) {
            self.location = location
            self.manualLayout = manualLayout
            self.result = result
        }
    }

    public let system: ServerSolarSystem
    public let applied: Applied
    public let rejected: Rejected

    private enum CodingKeys: String, CodingKey {
        case applied, rejected
    }

    public init(from decoder: Decoder) throws {
        system = try ServerSolarSystem(from: decoder)
        let container = try decoder.container(keyedBy: CodingKeys.self)
        applied = try container.decode(Applied.self, forKey: .applied)
        rejected = try container.decodeIfPresent(Rejected.self, forKey: .rejected) ?? Rejected()
    }
}

/// The site's stored location and layout, with the detector's result and any manual layout.
public struct ServerSolarLayoutRow: Decodable, Equatable, Sendable {
    public let latitude: Double?
    public let longitude: Double?
    public let locationSource: SolarLocationSource?
    public let locationSetAt: Date?
    public let result: DetectedSolarLayout?
    public let detectedAt: Date?
    public let attemptedAt: Date?
    public let detectorVersion: Int?
    public let resultLatitude: Double?
    public let resultLongitude: Double?
    public let resultLocationSource: SolarLocationSource?
    public let manualLayout: ServerManualLayout?
    public let manualSetAt: Date?
    public let revealOwed: Bool
}

/// The owner's manual description of the installation, as the server stores it.
public struct ServerManualLayout: Codable, Equatable, Sendable {
    public let systems: [ServerManualSystem]

    public init(systems: [ServerManualSystem]) {
        self.systems = systems
    }
}

/// One installation in a manual layout. Top-level rather than nested, to stay within the
/// nesting limit.
public struct ServerManualSystem: Codable, Equatable, Sendable {
    public let id: String?
    public let label: String?
    public let installMonth: Int?
    public let installYear: Int?
    public let inverterAcKw: Double?
    public let faces: [ServerManualFace]

    public init(
        id: String?, label: String?, installMonth: Int?, installYear: Int?,
        inverterAcKw: Double?, faces: [ServerManualFace]
    ) {
        self.id = id
        self.label = label
        self.installMonth = installMonth
        self.installYear = installYear
        self.inverterAcKw = inverterAcKw
        self.faces = faces
    }
}

/// One face of a manual system.
public struct ServerManualFace: Codable, Equatable, Sendable {
    public let id: String?
    public let label: String?
    public let panelCount: Int
    public let panelWatts: Double
    public let azimuthDegrees: Double?
    public let tiltDegrees: Double?

    public init(
        id: String?, label: String?, panelCount: Int, panelWatts: Double,
        azimuthDegrees: Double?, tiltDegrees: Double?
    ) {
        self.id = id
        self.label = label
        self.panelCount = panelCount
        self.panelWatts = panelWatts
        self.azimuthDegrees = azimuthDegrees
        self.tiltDegrees = tiltDegrees
    }
}

/// Onboarding progress for the site's history download and layout search.
public struct ServerOnboardingRow: Decodable, Equatable, Sendable {
    public enum Status: String, Decodable, Equatable, Sendable {
        case active, running, paused, finished
        /// Any value this build does not know yet.
        case unknown

        public init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Status(rawValue: raw) ?? .unknown
        }
    }

    public enum PauseReason: String, Decodable, Equatable, Sendable {
        case reconnectTesla = "reconnect_tesla"
        case signIn = "sign_in"
        /// Any value this build does not know yet.
        case unknown

        public init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = PauseReason(rawValue: raw) ?? .unknown
        }
    }

    public enum FinishReason: String, Decodable, Equatable, Sendable {
        case layoutFound = "layout_found"
        case layoutAlreadyUsable = "layout_already_usable"
        case reachedHistoryStart = "reached_history_start"
        case reachedOneYear = "reached_one_year"
        case noSolarProduction = "no_solar_production"
        case locationNeeded = "location_needed"
        case detectorNeedsOtherAction = "detector_needs_other_action"
        case historyUnavailable = "history_unavailable"
        /// Any reason this build does not know yet.
        case unknown

        public init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = FinishReason(rawValue: raw) ?? .unknown
        }
    }

    public let status: Status
    public let pauseReason: PauseReason?
    public let finishReason: FinishReason?
    public let nextAttemptAt: Date?
    public let waitReason: String?
    /// The oldest site-local day ("yyyy-MM-dd") onboarding has walked back to.
    public let oldestChecked: String?
    /// The site's first possible day of data, once the server has worked it out.
    public let historyStart: String?
}

/// How much of the site's history the server holds.
public struct ServerStoredHistory: Decodable, Equatable, Sendable {
    public let storedDays: Int
    public let earliestDay: String?
    public let latestDay: String?
}

/// The server's ready-made presentation of the solar setup for the apps to show.
public struct ServerSolarPresentation: Decodable, Equatable, Sendable {
    public enum Phase: String, Decodable, Equatable, Sendable {
        case loading, waiting, needsLocation, needsReconnect, foundImproving, foundFinal, unavailable
        /// Any value this build does not know yet.
        case unknown

        public init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Phase(rawValue: raw) ?? .unknown
        }
    }

    public struct Day: Decodable, Equatable, Sendable {
        public let day: String
        public let type: SolarDayType?
    }

    public let phase: Phase
    public let downloadedDays: Int
    public let producingDays: Int
    public let clearDays: Int
    public let days: [Day]
    public let isOnboardingActive: Bool
    public let revealOwed: Bool
    public let hasManualLayout: Bool
    public let wedgeAzimuthRange90: [Double]?
    public let teslaRetryAfter: Date?

    /// Whether a watcher should keep reading: onboarding is running, or is about to be. "Starts soon"
    /// has no onboarding row yet, and the nudge is what starts it.
    public var needsWatching: Bool {
        isOnboardingActive || phase == .loading || phase == .waiting
    }
}
