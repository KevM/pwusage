import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Site day year file loader")
struct SiteDayYearFileLoaderTests {
    let scope = SolarForecastSiteScope(accountScopeID: "account", siteID: "site-1")
    private let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

    private func api(_ entries: [SiteDayYearFileEntry]) -> FakeDayYearFilesAPI {
        FakeDayYearFilesAPI(
            manifest: DayYearFileFixtures.manifest(entries),
            files: Dictionary(uniqueKeysWithValues: entries.map { ($0.url, DayYearFileFixtures.gzip) }))
    }

    @Test("Merges a verified year file and reports its days as covered")
    func mergesVerifiedFile() async throws {
        let store = SolarHistoryStore(directory: directory)
        let loader = SiteDayYearFileLoader(api: api([DayYearFileFixtures.entry()]), history: store)
        let coverage = try await loader.load(scope: scope)
        #expect(coverage.historyStart == "2023-11-28")
        #expect(coverage.covers("2024-03-01"))
        #expect(coverage.covers("2024-03-02"))
        #expect(!coverage.covers("2024-03-03"))
        #expect(coverage.isCoveredYear(2024))
        #expect(try await store.allStoredDays(scope: scope) == ["2024-03-01"])
        // The changedSince watermark is untouched: the next sync still reads every changed day.
        #expect(try await store.isSynced(scope: scope, within: 3600, now: Date()) == false)
    }

    @Test("Skips a year whose version is already merged, also after a relaunch")
    func skipsKnownVersion() async throws {
        let fake = api([DayYearFileFixtures.entry()])
        let first = SolarHistoryStore(directory: directory)
        _ = try await SiteDayYearFileLoader(api: fake, history: first).load(scope: scope)
        let relaunched = SolarHistoryStore(directory: directory)
        let coverage = try await SiteDayYearFileLoader(api: fake, history: relaunched).load(scope: scope)
        #expect(fake.downloads == [2024])
        #expect(coverage.covers("2024-03-01"))
    }

    @Test("Downloads a year again when its version changes")
    func refetchesNewVersion() async throws {
        let store = SolarHistoryStore(directory: directory)
        let fake = api([DayYearFileFixtures.entry(version: "v1")])
        _ = try await SiteDayYearFileLoader(api: fake, history: store).load(scope: scope)
        fake.set(manifest: .success(DayYearFileFixtures.manifest([DayYearFileFixtures.entry(version: "v2")])))
        _ = try await SiteDayYearFileLoader(api: fake, history: store).load(scope: scope)
        #expect(fake.downloads == [2024, 2024])
    }

    @Test("A file whose checksum or size does not match is not merged or covered", arguments: [
        DayYearFileFixtures.entry(sha256: String(repeating: "0", count: 64)),
        DayYearFileFixtures.entry(bytes: 99)
    ])
    func rejectsMismatch(entry: SiteDayYearFileEntry) async throws {
        let store = SolarHistoryStore(directory: directory)
        let coverage = try await SiteDayYearFileLoader(api: api([entry]), history: store).load(scope: scope)
        #expect(!coverage.isCoveredYear(2024))
        #expect(try await store.allStoredDays(scope: scope).isEmpty)
    }

    @Test("A year the manifest no longer lists is not covered, even if merged before")
    func unlistedYearIsNotCovered() async throws {
        let store = SolarHistoryStore(directory: directory)
        let fake = api([DayYearFileFixtures.entry()])
        _ = try await SiteDayYearFileLoader(api: fake, history: store).load(scope: scope)
        fake.set(manifest: .success(DayYearFileFixtures.manifest([])))
        let coverage = try await SiteDayYearFileLoader(api: fake, history: store).load(scope: scope)
        #expect(!coverage.covers("2024-03-01"))
    }

    @Test("A failed manifest read throws so the caller can fall back")
    func manifestFailureThrows() async {
        let fake = api([])
        fake.set(manifest: .failure(PWUsageAPIError.recoverableServerError(statusCode: 500)))
        let loader = SiteDayYearFileLoader(api: fake, history: SolarHistoryStore(directory: directory))
        await #expect(throws: PWUsageAPIError.self) { try await loader.load(scope: scope) }
    }

    /// The server still retries a non-final empty day (`planMissingWindows`), so the walk must not skip it.
    @Test("Only final days count as covered")
    func nonFinalDaysAreNotCovered() async throws {
        let entry = DayYearFileFixtures.entry(
            sha256: DayYearFileFixtures.openEmptySha256, bytes: DayYearFileFixtures.openEmptyByteCount)
        let fake = FakeDayYearFilesAPI(
            manifest: DayYearFileFixtures.manifest([entry]), files: [entry.url: DayYearFileFixtures.openEmptyGzip])
        let store = SolarHistoryStore(directory: directory)
        let coverage = try await SiteDayYearFileLoader(api: fake, history: store).load(scope: scope)
        #expect(coverage.covers("2024-03-01"))
        #expect(!coverage.covers("2024-03-02"))
        // A relaunch reads the same answer from the saved marks.
        let again = try await SiteDayYearFileLoader(api: fake, history: SolarHistoryStore(directory: directory))
            .load(scope: scope)
        #expect(!again.covers("2024-03-02"))
        #expect(fake.downloads == [2024])
    }

    /// Sign-out clears the store while a download is in flight: nothing may be written after it.
    @Test("A sign-out during a download keeps the year off disk")
    func signOutDuringDownloadWritesNothing() async throws {
        let store = SolarHistoryStore(directory: directory)
        let fake = api([DayYearFileFixtures.entry()])
        fake.onDownload { try? await store.removeAll() }
        await #expect(throws: CancellationError.self) {
            try await SiteDayYearFileLoader(api: fake, history: store).load(scope: scope)
        }
        #expect(FileManager.default.fileExists(atPath: directory.path) == false)
        #expect(try await store.allStoredDays(scope: scope).isEmpty)
    }
}
