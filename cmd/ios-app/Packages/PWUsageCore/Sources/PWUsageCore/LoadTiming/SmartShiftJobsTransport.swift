#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// How the store reaches a site's Jobs on the server. The app supplies the HTTP implementation;
/// tests supply a fake.
public protocol SmartShiftJobsTransport: Sendable {
    func fetchJobs(siteID: String) async throws -> [SiteJob]
    func send(_ request: SiteJobRequest, siteID: String) async throws -> SiteJobsResult
}
