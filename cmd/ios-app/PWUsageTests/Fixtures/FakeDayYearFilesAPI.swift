import Foundation
@testable import PWUsage
import PWUsageCore

/// Serves a fixed manifest and file bytes; records each download. Lock-guarded: calls can overlap.
final class FakeDayYearFilesAPI: SiteDayYearFilesAPI, @unchecked Sendable {
    private let lock = NSLock()
    private var _manifest: Result<SiteDayYearFilesManifest, any Error>
    private var _files: [URL: Data] = [:]
    private var _downloads: [Int] = []
    private var _onDownload: (@Sendable () async -> Void)?

    init(manifest: SiteDayYearFilesManifest, files: [URL: Data] = [:]) {
        _manifest = .success(manifest)
        _files = files
    }

    var downloads: [Int] { lock.withLock { _downloads } }

    /// Runs after each download returns its bytes, before the caller merges them (a sign-out, say).
    func onDownload(_ action: @escaping @Sendable () async -> Void) { lock.withLock { _onDownload = action } }

    func set(manifest: Result<SiteDayYearFilesManifest, any Error>) { lock.withLock { _manifest = manifest } }

    func fetchDayYearFiles(siteID _: String) async throws -> SiteDayYearFilesManifest {
        try lock.withLock { try _manifest.get() }
    }

    func downloadDayYearFile(_ entry: SiteDayYearFileEntry) async throws -> Data {
        let data = try download(entry)
        if let action = lock.withLock({ _onDownload }) { await action() }
        return data
    }

    private func download(_ entry: SiteDayYearFileEntry) throws -> Data {
        try lock.withLock {
            _downloads.append(entry.year)
            guard let data = _files[entry.url] else {
                throw PWUsageAPIError.requestRejected(statusCode: 404, message: nil)
            }
            return data
        }
    }
}
