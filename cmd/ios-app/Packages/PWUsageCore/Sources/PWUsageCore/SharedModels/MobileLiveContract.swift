import Foundation

/// Outcome of a today refresh, reported in the `X-PWUsage-History-Refresh` header and the
/// `POST /api/site/[id]/days/today/refresh` body. Mirrors `MobileHistoryRefreshStatus` in
/// `cmd/next-app/src/lib/mobile-dashboard-contract.ts`.
public enum MobileHistoryRefreshStatus: String, Codable, Sendable {
    case changed, current, overdue, pending, failed, throttled
    case awaitingData = "awaiting-data"
}

/// Small foreground response from `GET /api/site/[id]/power`, independent of history and rate-plan
/// summaries. The client half of `MobileLivePowerContract` in
/// `cmd/next-app/src/lib/mobile-dashboard-contract.ts`: change both in the same PR.
public struct MobileLivePowerResponse: Codable, Equatable, Sendable {
    /// A battery charge reading older than this is unknown, never "fresh". Mirrors the server
    /// rule in `buildMobileLivePowerContract` — change one and you must change both: the server
    /// constant is `MOBILE_SOC_MAX_AGE_MS` in
    /// `cmd/next-app/src/lib/mobile-dashboard-contract.ts`, which uses the same inclusive `<=`
    /// edge. Without the client copy, a drifted, proxied, or cached response would present a
    /// stale percentage as current.
    public static let stateOfChargeMaximumAge: TimeInterval = 2 * 3600

    public let version: Int
    public let siteID: String
    public let live: Live
    public let stateOfCharge: Double?
    public let sources: Sources

    public struct Live: Codable, Equatable, Sendable {
        public let solarPower: Double
        public let loadPower: Double
        public let batteryPower: Double
        public let gridPower: Double

        /// Power readings are non-optional doubles, so a non-finite value has no "unknown" to map
        /// to without inventing one: `loadPower` drives the home total, so a null there would
        /// ripple. `0` is the honest floor — no generation, no draw — and both `batterySymbol` and
        /// the direction arrow already handle zero cleanly. This also means the map is
        /// defence-in-depth rather than wire-reachable validation: `JSONDecoder` rejects a number
        /// it cannot represent as a Swift `Double` (`1e400` and friends) and `NaN`/`Infinity` are
        /// not valid JSON, so nothing non-finite can arrive from a response. Negative readings are
        /// left alone, because negative grid and battery power are legitimate.
        public static func finiteOrZero(_ value: Double) -> Double { value.isFinite ? value : 0 }

        public init(solarPower: Double, loadPower: Double, batteryPower: Double, gridPower: Double) {
            self.solarPower = Self.finiteOrZero(solarPower)
            self.loadPower = Self.finiteOrZero(loadPower)
            self.batteryPower = Self.finiteOrZero(batteryPower)
            self.gridPower = Self.finiteOrZero(gridPower)
        }

        public init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: LiveCodingKeys.self)
            solarPower = Self.finiteOrZero(try container.decode(Double.self, forKey: .solarPower))
            loadPower = Self.finiteOrZero(try container.decode(Double.self, forKey: .loadPower))
            batteryPower = Self.finiteOrZero(try container.decode(Double.self, forKey: .batteryPower))
            gridPower = Self.finiteOrZero(try container.decode(Double.self, forKey: .gridPower))
        }

        /// Encoding uses the same keys as decoding, so the two cannot drift apart.
        public func encode(to encoder: Encoder) throws {
            var container = encoder.container(keyedBy: LiveCodingKeys.self)
            try container.encode(solarPower, forKey: .solarPower)
            try container.encode(loadPower, forKey: .loadPower)
            try container.encode(batteryPower, forKey: .batteryPower)
            try container.encode(gridPower, forKey: .gridPower)
        }
    }

    public struct Sources: Codable, Equatable, Sendable {
        public let liveStatusAt: Date?
        public let stateOfChargeAt: Date?

        public init(liveStatusAt: Date?, stateOfChargeAt: Date?) {
            self.liveStatusAt = liveStatusAt
            self.stateOfChargeAt = stateOfChargeAt
        }
    }

    public enum ContractError: Error, Equatable, Sendable {
        case unsupportedVersion(Int)
        case siteMismatch(expected: String, actual: String)
    }

    private enum CodingKeys: String, CodingKey { case version, siteID, live, stateOfCharge, sources }

    public init(
        version: Int = 1,
        siteID: String,
        live: Live,
        stateOfCharge: Double?,
        sources: Sources
    ) {
        self.version = version
        self.siteID = siteID
        self.live = live
        self.stateOfCharge = stateOfCharge
        self.sources = sources
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        version = try container.decode(Int.self, forKey: .version)
        guard version == 1 else { throw ContractError.unsupportedVersion(version) }
        siteID = try container.decode(String.self, forKey: .siteID)
        live = try container.decode(Live.self, forKey: .live)
        sources = try container.decode(Sources.self, forKey: .sources)
        stateOfCharge = Self.validatedStateOfCharge(
            try container.decodeIfPresent(Double.self, forKey: .stateOfCharge),
            takenAt: sources.stateOfChargeAt, now: decoder.injectedCurrentDate ?? Date()
        )
    }

    public func validating(siteID expected: String) throws -> Self {
        guard siteID == expected else {
            throw ContractError.siteMismatch(expected: expected, actual: siteID)
        }
        return self
    }

    /// A reading that cannot be dated, or that is out of range, is unknown rather than wrong.
    /// Suppressing towards `nil` is deliberate: a dropped timestamp must show `--`, not a
    /// reading we cannot vouch for.
    public static func validatedStateOfCharge(_ reported: Double?, takenAt: Date?, now: Date) -> Double? {
        guard let reported, reported.isFinite, (0 ... 100).contains(reported) else { return nil }
        guard let takenAt else { return nil }
        let age = now.timeIntervalSince(takenAt)
        guard age >= 0, age <= stateOfChargeMaximumAge else { return nil }
        return reported
    }
}

/// Lifted out of `MobileLivePowerResponse.Live` so the coding keys stay one type level deep.
private enum LiveCodingKeys: String, CodingKey {
    case solarPower, loadPower, batteryPower, gridPower
}

/// The active TOU period's load-timing slice, projected locally by `ActiveLoadTimingProjection`.
public struct ActiveLoadTiming: Codable, Equatable, Sendable {
    public let periodName: String
    public let buyRate: Double
    public let sellRate: Double
    public let marginalCost: Double?
    public let basis: String
    public let balanceKwh: Double?
    public let energyDataThrough: Date?

    public init(
        periodName: String, buyRate: Double, sellRate: Double, marginalCost: Double?, basis: String,
        balanceKwh: Double?, energyDataThrough: Date?
    ) {
        self.periodName = periodName
        self.buyRate = buyRate
        self.sellRate = sellRate
        self.marginalCost = marginalCost
        self.basis = basis
        self.balanceKwh = balanceKwh
        self.energyDataThrough = energyDataThrough
    }
}

/// One bill period's totals (`MobileBillPeriod` in `mobile-dashboard-contract.ts`).
public struct Period: Codable, Equatable, Sendable {
    public let tariffName: String
    public let periodName: String
    public let netGridKwh: Double
    public let cost: Double

    public init(tariffName: String, periodName: String, netGridKwh: Double, cost: Double) {
        self.tariffName = tariffName
        self.periodName = periodName
        self.netGridKwh = netGridKwh
        self.cost = cost
    }

    public var hasFiniteAmounts: Bool { cost.isFinite }
}
