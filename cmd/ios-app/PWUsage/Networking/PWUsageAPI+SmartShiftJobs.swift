import Foundation
import PWUsageCore

extension PWUsageAPI {
    func fetchJobs(siteID: String) async throws -> [SiteJob] {
        let data = try await request(url: makeSiteURL(siteID: siteID, suffix: "jobs"))
        do {
            return try JSONDecoder().decode(SiteJobsResult.self, from: data).jobs
        } catch { throw PWUsageAPIError.invalidResponse }
    }

    func send(_ request: SiteJobRequest, siteID: String) async throws -> SiteJobsResult {
        var urlRequest = try URLRequest(url: makeSiteURL(siteID: siteID, suffix: request.pathSuffix))
        urlRequest.httpMethod = request.method
        if let body = try request.body() {
            urlRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
            urlRequest.httpBody = body
        }
        let data = try await perform(urlRequest)
        do {
            return try JSONDecoder().decode(SiteJobsResult.self, from: data)
        } catch { throw PWUsageAPIError.invalidResponse }
    }
}
