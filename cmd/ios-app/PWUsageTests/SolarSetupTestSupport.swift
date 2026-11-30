import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

/// Shared by the server solar setup tests: a scriptable `SolarSetupAPI` and small recorders.
actor FakeSolarSetupAPI: SolarSetupAPI {
    var next: SolarSystemFetch
    /// What the write routes answer, when it differs from what a fetch answers.
    var writeNext: SolarSystemFetch?
    /// While set, a fetch parks after recording its call until `releaseFetch()`.
    var holdsFetch = false
    /// While set, a fetch that carries the reveal acknowledgement fails like an unreachable server.
    var failsAcknowledgement = false
    /// While set, every fetch fails like an unreachable server.
    var failsFetch = false
    private(set) var fetchIsParked = false
    private var parked: CheckedContinuation<Void, Never>?
    private(set) var calls: [String] = []
    /// Fetches sent with `ackReveal=1`; each is also a "fetch" in `calls`.
    private(set) var acknowledgements = 0
    /// What each nudge answers, in order; `.accepted` once these run out.
    var nudgeAnswers: [SolarSetupNudge] = []
    private(set) var lastEtag: String?
    private(set) var lastLocation: SolarHomeLocation?
    /// What the import answers; it fails like an unreachable server until a test scripts it.
    var importAnswer: Result<SolarSetupImport, any Error> = .failure(PWUsageAPIError.invalidResponse)
    private(set) var imports: [(siteID: String, upload: SolarSetupUpload)] = []
    /// Runs after each import is recorded, before it answers.
    var afterImport: (@Sendable () async -> Void)?

    init(next: SolarSystemFetch) { self.next = next }

    func fetchSolarSystem(siteID: String, etag: String?, acknowledgingReveal: Bool) async throws -> SolarSystemFetch {
        calls.append("fetch")
        if acknowledgingReveal {
            acknowledgements += 1
            if failsAcknowledgement { throw PWUsageAPIError.invalidResponse }
        }
        if failsFetch { throw URLError(.notConnectedToInternet) }
        lastEtag = etag
        let answer = next
        if holdsFetch {
            fetchIsParked = true
            await withCheckedContinuation { parked = $0 }
            fetchIsParked = false
        }
        return answer
    }

    func saveLocation(_ location: SolarHomeLocation, siteID: String) async throws -> SolarSystemFetch {
        calls.append("saveLocation")
        lastLocation = location
        return writeNext ?? next
    }

    func clearLocation(siteID: String) async throws -> SolarSystemFetch { calls.append("clearLocation"); return next }
    func saveManualLayout(_ layout: ServerManualLayout, siteID: String) async throws -> SolarSystemFetch {
        calls.append("saveManualLayout"); return next
    }

    func clearManualLayout(siteID: String) async throws -> SolarSystemFetch {
        calls.append("clearManualLayout"); return next
    }

    func importSolarSetup(_ upload: SolarSetupUpload, siteID: String) async throws -> SolarSetupImport {
        imports.append((siteID, upload))
        await afterImport?()
        return try importAnswer.get()
    }

    func setAfterImport(_ hook: (@Sendable () async -> Void)?) { afterImport = hook }

    func setImportAnswer(_ answer: Result<SolarSetupImport, any Error>) { importAnswer = answer }

    func nudgeOnboarding(siteID: String) async throws -> SolarSetupNudge {
        calls.append("nudge")
        return nudgeAnswers.isEmpty ? .accepted : nudgeAnswers.removeFirst()
    }

    func setNudgeAnswers(_ answers: [SolarSetupNudge]) { nudgeAnswers = answers }
    func count(_ call: String) -> Int { calls.count { $0 == call } }
    func restartOnboarding(siteID: String) async throws -> SolarSystemFetch {
        calls.append("restart"); return next
    }

    func setFailsAcknowledgement(_ fails: Bool) { failsAcknowledgement = fails }
    func setFailsFetch(_ fails: Bool) { failsFetch = fails }
    func setNext(_ fetch: SolarSystemFetch) { next = fetch }
    func setWriteNext(_ fetch: SolarSystemFetch?) { writeNext = fetch }
    func holdFetch() { holdsFetch = true }

    func releaseFetch() {
        holdsFetch = false
        parked?.resume()
        parked = nil
    }
}

final class SolarTestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Date
    init(_ value: Date) { self.value = value }
    var now: Date { lock.withLock { value } }
    func advance(_ seconds: TimeInterval) { lock.withLock { value = value.addingTimeInterval(seconds) } }
}

final class SolarChangeLog: @unchecked Sendable {
    private let lock = NSLock()
    private var scopes: [SolarForecastSiteScope] = []
    func add(_ scope: SolarForecastSiteScope) { lock.withLock { scopes.append(scope) } }
    var all: [SolarForecastSiteScope] { lock.withLock { scopes } }
}

final class SolarFixtureAnchor {}

/// Server bodies for coordinator tests, cut from the shared `server-solar-system.json` fixture.
enum SolarSetupFixture {
    /// The fixture with its location moved and, unless `withLayout`, no detected result or manual
    /// layout; `manual: false` drops only the manual layout.
    static func fetch(
        latitude: Double? = nil, longitude: Double? = nil, withLayout: Bool = true, manual: Bool = true
    ) throws
        -> SolarSystemFetch {
        let url = try #require(Bundle(for: SolarFixtureAnchor.self)
            .url(forResource: "server-solar-system", withExtension: "json"))
        var root = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        var layout = try #require(root["solarLayout"] as? [String: Any])
        if let latitude, let longitude {
            layout["latitude"] = latitude
            layout["longitude"] = longitude
            layout["resultLatitude"] = latitude
            layout["resultLongitude"] = longitude
        }
        if !withLayout {
            for key in ["result", "status", "detectedAt", "attemptedAt", "manualLayout", "manualSetAt"] {
                layout[key] = NSNull()
            }
        }
        if !manual { layout["manualLayout"] = NSNull() }
        root["solarLayout"] = layout
        let data = try JSONSerialization.data(withJSONObject: root)
        let system = try MobileContractDecoder.make().decode(ServerSolarSystem.self, from: data)
        return .body(system, data: data, etag: "\"v1\"")
    }
}
