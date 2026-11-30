import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("Solar setup upload ledger")
struct SolarSetupUploadLedgerTests {
    private let scope = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-a")
    private let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)

    private var fileURL: URL { folder.appendingPathComponent("SolarSetupUploads.json") }

    @Test("A marked site stays marked across a restart, and only for its own account and site")
    func marksPersist() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let ledger = SolarSetupUploadLedger(fileURL: fileURL)
        #expect(await ledger.isUploaded(scope) == false)

        try await ledger.markUploaded(scope, at: Date(timeIntervalSince1970: 10))

        let restarted = SolarSetupUploadLedger(fileURL: fileURL)
        #expect(await restarted.isUploaded(scope))
        let otherAccount = SolarForecastSiteScope(accountScopeID: "account-b", siteID: "site-a")
        let otherSite = SolarForecastSiteScope(accountScopeID: "account-a", siteID: "site-b")
        #expect(await restarted.isUploaded(otherAccount) == false)
        #expect(await restarted.isUploaded(otherSite) == false)
    }

    @Test("The file maps account|site to a date and stays out of backups")
    func fileShape() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let ledger = SolarSetupUploadLedger(fileURL: fileURL)
        try await ledger.markUploaded(scope, at: Date(timeIntervalSince1970: 10))

        let decoded = try JSONDecoder().decode([String: Date].self, from: Data(contentsOf: fileURL))
        #expect(decoded == ["account-a|site-a": Date(timeIntervalSince1970: 10)])
        #expect(try fileURL.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup == true)
    }

    @Test("Removing everything forgets every mark and deletes the file")
    func removeAllForgets() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        let ledger = SolarSetupUploadLedger(fileURL: fileURL)
        try await ledger.markUploaded(scope, at: Date())

        try await ledger.removeAll()

        #expect(await ledger.isUploaded(scope) == false)
        #expect(!FileManager.default.fileExists(atPath: fileURL.path))
        #expect(await SolarSetupUploadLedger(fileURL: fileURL).isUploaded(scope) == false)
    }

    @Test("An unreadable file counts as empty")
    func corruptFileIsEmpty() async throws {
        defer { try? FileManager.default.removeItem(at: folder) }
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data("not json".utf8).write(to: fileURL)

        let ledger = SolarSetupUploadLedger(fileURL: fileURL)
        #expect(await ledger.isUploaded(scope) == false)
        try await ledger.markUploaded(scope, at: Date())
        #expect(await ledger.isUploaded(scope))
    }
}
