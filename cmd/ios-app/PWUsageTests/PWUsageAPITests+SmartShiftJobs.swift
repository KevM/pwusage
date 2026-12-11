import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

extension PWUsageAPITests {
    @Test("Fetching Jobs reads the site's jobs route")
    func fetchJobsTransport() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            return (try Self.fillResponse(request, status: 200), Data(#"{"jobs":[]}"#.utf8))
        }
        let jobs = try await api.fetchJobs(siteID: "s1")
        #expect(jobs.isEmpty)
        #expect(recorded?.httpMethod == "GET")
        #expect(recorded?.url?.path == "/api/site/s1/jobs")
    }

    @Test("Reordering Jobs patches the jobs route with a JSON body and no Origin header")
    func sendReorderTransport() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            return (try Self.fillResponse(request, status: 200), Data(#"{"jobs":[]}"#.utf8))
        }
        let result = try await api.send(.reorder(orderedIDs: ["car"]), siteID: "s1")
        #expect(result.jobs.isEmpty)
        #expect(recorded?.httpMethod == "PATCH")
        #expect(recorded?.url?.path == "/api/site/s1/jobs")
        #expect(recorded?.value(forHTTPHeaderField: "Content-Type") == "application/json")
        #expect(recorded?.value(forHTTPHeaderField: "Origin") == nil)
    }

    @Test("Deleting a Job sends no body and no content type")
    func sendDeleteTransport() async throws {
        var recorded: URLRequest?
        StubURLProtocol.requestHandler = { request in
            recorded = request
            return (try Self.fillResponse(request, status: 200), Data(#"{"jobs":[]}"#.utf8))
        }
        _ = try await api.send(.delete(id: "a b"), siteID: "s1")
        #expect(recorded?.httpMethod == "DELETE")
        #expect(recorded?.url?.absoluteString.hasSuffix("/api/site/s1/jobs/a%20b") == true)
        #expect(recorded?.value(forHTTPHeaderField: "Content-Type") == nil)
    }

    @Test("A rejected Job request carries the server's message, and a malformed answer is invalid")
    func jobsFailures() async throws {
        StubURLProtocol.requestHandler = { request in
            (try Self.fillResponse(request, status: 400), Data(#"{"error":"Invalid job kind."}"#.utf8))
        }
        await #expect(throws: PWUsageAPIError.requestRejected(statusCode: 400, message: "Invalid job kind.")) {
            _ = try await api.send(.reorder(orderedIDs: ["car"]), siteID: "s1")
        }
        StubURLProtocol.requestHandler = { request in
            (try Self.fillResponse(request, status: 200), Data(#"{"jobs":"nope"}"#.utf8))
        }
        await #expect(throws: PWUsageAPIError.invalidResponse) { _ = try await api.fetchJobs(siteID: "s1") }
    }
}
