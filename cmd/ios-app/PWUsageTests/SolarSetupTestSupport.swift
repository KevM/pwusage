import Foundation
@testable import PWUsage
import PWUsageCore

/// Shared by the server solar setup tests: a scriptable `SolarSetupAPI` and small recorders.
actor FakeSolarSetupAPI: SolarSetupAPI {
    var next: SolarSystemFetch
    /// What the write routes answer, when it differs from what a fetch answers.
    var writeNext: SolarSystemFetch?
    /// While set, a fetch parks after recording its call until `releaseFetch()`.
    var holdsFetch = false
    private(set) var fetchIsParked = false
    private var parked: CheckedContinuation<Void, Never>?
    private(set) var calls: [String] = []
    private(set) var lastEtag: String?
    private(set) var lastLocation: SolarHomeLocation?

    init(next: SolarSystemFetch) { self.next = next }

    func fetchSolarSystem(siteID: String, etag: String?, acknowledgingReveal: Bool) async throws -> SolarSystemFetch {
        calls.append("fetch")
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
        throw PWUsageAPIError.invalidResponse
    }

    func nudgeOnboarding(siteID: String) async throws -> SolarSetupNudge { .accepted }
    func restartOnboarding(siteID: String) async throws -> SolarSystemFetch {
        calls.append("restart"); return next
    }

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
