import CryptoKit
import Foundation

extension SolarForecastSiteScope {
    /// A file-name-safe digest of the scope, for per-site storage.
    public var storageHash: String {
        SHA256.hash(data: Data("\(accountScopeID)|\(siteID)".utf8)).map { String(format: "%02x", $0) }.joined()
    }
}

/// Completed years of the health pass, one small JSON file per site and year. Derived data: it is
/// never synced, and losing it only costs a recompute. Horizons hold -infinity, so floats are
/// written as strings where they are not finite.
public struct SolarHealthCache: Sendable {
    public let directory: URL

    public init(directory: URL? = nil, fileManager: FileManager = .default) {
        self.directory = directory ?? (fileManager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? fileManager.temporaryDirectory).appendingPathComponent("SolarHealth", isDirectory: true)
    }

    /// The cached year, nil when none exists or it cannot be read.
    public func year(_ year: Int, scope: SolarForecastSiteScope) -> SolarHealthYear? {
        guard let data = try? Data(contentsOf: file(year, scope: scope)) else { return nil }
        let decoder = JSONDecoder()
        decoder.nonConformingFloatDecodingStrategy = Self.floatStrategyDecoding
        return try? decoder.decode(SolarHealthYear.self, from: data)
    }

    public func store(_ year: SolarHealthYear, scope: SolarForecastSiteScope) throws {
        let folder = siteDirectory(scope)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let encoder = JSONEncoder()
        encoder.nonConformingFloatEncodingStrategy = Self.floatStrategyEncoding
        #if os(iOS)
            let writeOptions: Data.WritingOptions = [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
        #else
            let writeOptions: Data.WritingOptions = [.atomic]
        #endif
        try encoder.encode(year).write(to: file(year.year, scope: scope), options: writeOptions)
    }

    public func remove(scope: SolarForecastSiteScope) throws {
        let folder = siteDirectory(scope)
        if FileManager.default.fileExists(atPath: folder.path) { try FileManager.default.removeItem(at: folder) }
    }

    public func siteDirectory(_ scope: SolarForecastSiteScope) -> URL {
        directory.appendingPathComponent(scope.storageHash, isDirectory: true)
    }

    private func file(_ year: Int, scope: SolarForecastSiteScope) -> URL {
        siteDirectory(scope).appendingPathComponent("\(year).json")
    }

    private static let floatStrategyEncoding = JSONEncoder.NonConformingFloatEncodingStrategy.convertToString(
        positiveInfinity: "inf", negativeInfinity: "-inf", nan: "nan")
    private static let floatStrategyDecoding = JSONDecoder.NonConformingFloatDecodingStrategy.convertFromString(
        positiveInfinity: "inf", negativeInfinity: "-inf", nan: "nan")
}

extension SolarHealthReference {
    /// Identifies the reference in the cache: any change to a face, a date or the source changes it.
    var key: String {
        let text = ([source.rawValue] + steps.map { step in
            let from = step.from == .distantPast ? "start" : String(Int(step.from.timeIntervalSince1970))
            let planes = step.planes.map { plane in
                [plane.azimuth, plane.tilt, plane.effectiveKw].map { String(format: "%.3f", $0) }.joined(separator: ",")
            }
            return "\(from)>" + planes.joined(separator: ";")
        }).joined(separator: "|")
        return SHA256.hash(data: Data(text.utf8)).prefix(10).map { String(format: "%02x", $0) }.joined()
    }
}

extension SolarHealthPass.Context {
    public init(
        scope: SolarForecastSiteScope, cache: SolarHealthCache, now: Date, snowDays: Set<String> = []
    ) {
        self.init(now: now, snowDays: snowDays, cache: SolarHealthPass.YearCache(
            key: Self.cacheKey,
            read: { cache.year($0, scope: scope) },
            store: { try cache.store($0, scope: scope) }
        ))
    }

    private static func cacheKey(
        place: SolarHealthYearFit.Place, slice: [(timestamp: Date, solarWh: Double)]
    ) -> String {
        var hasher = SHA256()
        let header = [
            place.reference.key, "detector\(SolarLayoutDetector.version)", "pass\(SolarHealthPass.version)",
            String(format: "%.3f,%.3f", place.latitude, place.longitude), place.timeZone.identifier,
            String(slice.count)
        ].joined(separator: "|")
        hasher.update(data: Data(header.utf8))
        for sample in slice {
            var timeBits = sample.timestamp.timeIntervalSince1970.bitPattern.littleEndian
            var energyBits = sample.solarWh.bitPattern.littleEndian
            withUnsafeBytes(of: &timeBits) { hasher.update(bufferPointer: $0) }
            withUnsafeBytes(of: &energyBits) { hasher.update(bufferPointer: $0) }
        }
        return hasher.finalize().prefix(10).map { String(format: "%02x", $0) }.joined()
    }
}
