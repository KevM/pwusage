import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    @Test("A first analysis request uses the site route and decodes a pending snapshot")
    func solarAnalysisPending() async throws {
        StubURLProtocol.requestHandler = { request in
            #expect(request.url?.path == "/api/site/s1/solar-analysis")
            #expect(request.httpMethod == "GET")
            return (try Self.fillResponse(request, status: 200, headers: [:]), Data(#"{"snapshot":null}"#.utf8))
        }
        #expect(try await api.fetchSolarAnalysis(siteID: "s1") == nil)
    }

    @Test("An analysis snapshot preserves its timestamp and each section's reason")
    func solarAnalysisUnavailableSections() async throws {
        StubURLProtocol.requestHandler = { request in
            let body = #"""
            {"snapshot":{"computedAt":"2026-12-04T11:23:01.464Z","currency":"USD",
             "historyFrom":"2023-11-14","weatherComplete":false,
             "savingsUnavailable":"repricing","solarHealthUnavailable":"no_layout"}}
            """#
            return (try Self.fillResponse(request, status: 200, headers: [:]), Data(body.utf8))
        }
        let snapshot = try #require(try await api.fetchSolarAnalysis(siteID: "s1"))
        #expect(snapshot.computedAt.timeIntervalSince1970 == 1_796_383_381.464)
        #expect(snapshot.savingsUnavailable == .repricing)
        #expect(snapshot.solarHealthUnavailable == .noLayout)
        #expect(snapshot.weatherComplete == false)
    }

    @Test("Solar analysis uses the client's standard response to denied site access")
    func solarAnalysisDenied() async {
        StubURLProtocol.requestHandler = { request in
            (try Self.fillResponse(request, status: 401, headers: [:]), Data())
        }
        await #expect(throws: PWUsageAPIError.signInRequired) {
            try await api.fetchSolarAnalysis(siteID: "other-site")
        }
    }

    @Test("A Solar Health snapshot decodes the native report and the interactive shade data")
    func solarAnalysisHealthDetails() async throws {
        StubURLProtocol.requestHandler = { request in
            let body = #"""
            {"snapshot":{"computedAt":"2026-12-04T11:23:01.464Z","currency":"USD",
              "solarHealth":{"report":{"source":"detected","allFindings":[],"dailyRatios":[],
                "shading":{"entries":[]},"dirtLevel":{"isActive":false},
                "changeOverTime":{"years":[],"months":[],"hasEnoughHistoryForTrend":false}},
                "inspection":{"precipitationDays":10,"years":[{"year":2026,"clearDays":35,
                  "shade":[{"season":"winter","map":{"horizon":["-Infinity",5],"hotBins":[]},"clearDays":12}]}]}}}}
            """#
            return (try Self.fillResponse(request, status: 200, headers: [:]), Data(body.utf8))
        }
        let snapshot = try #require(try await api.fetchSolarAnalysis(siteID: "s1"))
        #expect(snapshot.solarHealth?.report?.source == .detected)
        #expect(snapshot.solarHealth?.inspection?.precipitationDays == 10)
        #expect(snapshot.solarHealth?.inspection?.years.first?.shade.first?.map.horizon == [-.infinity, 5])
    }
}
