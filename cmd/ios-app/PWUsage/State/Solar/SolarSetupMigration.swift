import Foundation
import os
import PWUsageCore

/// What the migration waits on before it reads the phone's record a second time.
protocol SolarCloudInitialFetching: Sendable {
    func awaitInitialFetch() async
}

extension SolarLayoutCloudSync: SolarCloudInitialFetching {}

/// Sends each site's solar setup to the server once per account and site (spec section 4): what the
/// phone holds locally, or what iCloud brings if it holds nothing, even when that is empty, because
/// the import also starts server onboarding. The ledger remembers who has been sent.
actor SolarSetupMigration {
    private static let logger = Logger(subsystem: "fm.rodeo.pwusage", category: "solar-layout")

    private let api: any SolarSetupAPI
    private let records: SolarLayoutRecordStore
    private let cloud: any SolarCloudInitialFetching
    private let setup: ServerSolarLayoutRecords
    private let ledger: SolarSetupUploadLedger
    private let calendar: Calendar
    private let now: @Sendable () -> Date
    private var isRunning = false

    init(
        api: any SolarSetupAPI, records: SolarLayoutRecordStore, cloud: any SolarCloudInitialFetching,
        setup: ServerSolarLayoutRecords, ledger: SolarSetupUploadLedger,
        calendar: Calendar = .current, now: @escaping @Sendable () -> Date = Date.init
    ) {
        self.api = api
        self.records = records
        self.cloud = cloud
        self.setup = setup
        self.ledger = ledger
        self.calendar = calendar
        self.now = now
    }

    /// One site at a time. Stops between sites when cancelled, and when the server cannot be reached
    /// or the sign-in is gone, since the remaining sites would fail the same way; whatever stays
    /// unmarked is tried again at the next activation. A second call while one runs does nothing.
    func run(accountScopeID: String, siteIDs: [String]) async {
        guard !isRunning else { return }
        isRunning = true
        defer { isRunning = false }
        var awaitedICloud = false
        for siteID in siteIDs {
            guard !Task.isCancelled else { return }
            let scope = SolarForecastSiteScope(accountScopeID: accountScopeID, siteID: siteID)
            guard await !ledger.isUploaded(scope) else { continue }
            let record = await localRecord(scope, awaitedICloud: &awaitedICloud)
            guard !Task.isCancelled else { return }
            guard await upload(record, scope: scope) else { return }
        }
    }

    /// The phone's own record; when there is none, what iCloud's one-time read brings.
    private func localRecord(_ scope: SolarForecastSiteScope, awaitedICloud: inout Bool) async -> SolarLayoutRecord? {
        if let record = try? await records.record(scope: scope) { return record }
        if !awaitedICloud {
            awaitedICloud = true
            await cloud.awaitInitialFetch()
        }
        return try? await records.record(scope: scope)
    }

    /// False when the run should stop.
    private func upload(_ record: SolarLayoutRecord?, scope: SolarForecastSiteScope) async -> Bool {
        let body = SolarSetupUpload(record: record, calendar: calendar)
        do {
            let ticket = await setup.reserveWrite(scope: scope)
            let imported = try await api.importSolarSetup(body, siteID: scope.siteID)
            log(imported.result.rejected, siteID: scope.siteID)
            do {
                let stored = try await setup.adopt(imported.data, etag: imported.etag, scope: scope, ticket: ticket)
                // A save answered first; the server may have applied the import after it, so ask.
                if !stored { _ = try? await setup.refresh(scope: scope) }
            } catch is CancellationError {
                // The account changed meanwhile: nothing may be recorded for it.
                return false
            } catch {
                // Unmarked, so the phone's own record stays the truth and the next activation sends again
                // (the server's import is idempotent).
                Self.logger.error("Could not keep the imported solar setup for site \(scope.siteID, privacy: .private)")
                return true
            }
            await markDone(scope)
            return true
        } catch PWUsageAPIError.requestRejected(let status, _) {
            Self.logger.error(
                "The server refused the solar setup import for site \(scope.siteID, privacy: .private): \(status)")
            await markDone(scope)
            // The phone's record no longer counts, so show whatever the server holds instead of nothing.
            _ = try? await setup.refresh(scope: scope)
            return true
        } catch PWUsageAPIError.signInRequired, is CancellationError, is URLError {
            return false
        } catch {
            Self.logger.error("Solar setup import failed for site \(scope.siteID, privacy: .private); will retry")
            return true
        }
    }

    private func markDone(_ scope: SolarForecastSiteScope) async {
        do {
            try await ledger.markUploaded(scope, at: now())
        } catch {
            Self.logger.error("Could not record the solar setup import for site \(scope.siteID, privacy: .private)")
        }
    }

    /// Group names and the server's validation reasons, which carry no user values; never coordinates.
    private func log(_ rejected: ServerSolarImport.Rejected, siteID: String) {
        for (group, reason) in [
            ("location", rejected.location), ("manualLayout", rejected.manualLayout), ("result", rejected.result)
        ] {
            guard let reason else { continue }
            Self.logger.notice(
                """
                Solar setup import for site \(siteID, privacy: .private) rejected \(group, privacy: .public): \
                \(reason, privacy: .public)
                """)
        }
    }
}
