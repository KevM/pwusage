import PWUsageCore

/// Readers' view of a site's layout record. The server adapter, the legacy local store and test
/// fakes conform.
protocol SolarLayoutRecordSource: Sendable {
    func record(scope: SolarForecastSiteScope) async throws -> SolarLayoutRecord?
}

extension SolarLayoutRecordStore: SolarLayoutRecordSource {}
