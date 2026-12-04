import Foundation
import PWUsageCore

protocol SolarAnalysisAPI: Sendable {
    func fetchSolarAnalysis(siteID: String) async throws -> SolarAnalysisSnapshot?
}

extension PWUsageAPI: SolarAnalysisAPI {
    func fetchSolarAnalysis(siteID: String) async throws -> SolarAnalysisSnapshot? {
        let data = try await request(url: makeSiteURL(siteID: siteID, suffix: "solar-analysis"))
        do {
            return try SolarAnalysisSnapshot.decoder().decode(SolarAnalysisResponse.self, from: data).snapshot
        } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }
}
