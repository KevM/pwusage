import Foundation
import PWUsageCore

/// Settled-year day files: the manifest comes from the app's API; each file comes straight from
/// storage through its presigned link, on a session that never sends the app's cookies.
extension PWUsageAPI: SiteDayYearFilesAPI {
    static func makeFileSessionConfiguration() -> URLSessionConfiguration {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        return configuration
    }

    func fetchDayYearFiles(siteID: String) async throws -> SiteDayYearFilesManifest {
        let data = try await request(url: makeSiteURL(siteID: siteID, suffix: "days/years"))
        do { return try MobileContractDecoder.make().decode(SiteDayYearFilesManifest.self, from: data) } catch {
            throw PWUsageAPIError.invalidResponse
        }
    }

    func downloadDayYearFile(_ entry: SiteDayYearFileEntry) async throws -> Data {
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await fileSession.data(from: entry.url)
        } catch let error as URLError where error.code == .cancelled {
            throw CancellationError()
        }
        guard let http = response as? HTTPURLResponse else { throw PWUsageAPIError.invalidResponse }
        guard http.statusCode == 200 else {
            if (500 ..< 600).contains(http.statusCode) {
                throw PWUsageAPIError.recoverableServerError(statusCode: http.statusCode)
            }
            throw PWUsageAPIError.requestRejected(statusCode: http.statusCode, message: nil)
        }
        return data
    }
}
