import Foundation
@testable import PWUsageCore
import Testing

@Suite("EV trip summary")
struct EvTripSummaryTests {
    private let now = EvFixtures.date("2026-12-10T12:00:00Z")

    private func saved(
        _ hash: String, job: String = "car-1", start: String, end: String,
        excluded: Bool = false, skip: String? = nil
    ) -> EvSavedTrip {
        EvSavedTrip(EvFixtures.trip(hash, job: job, start: start, end: end, excluded: excluded, skip: skip))
    }

    @Test("leaves out excluded, skipped, finished and other cars' trips")
    func filters() {
        let trips = [
            saved("ok", start: "2026-12-11T09:00:00Z", end: "2026-12-11T10:00:00Z"),
            saved("ex", start: "2026-12-11T09:00:00Z", end: "2026-12-11T10:00:00Z", excluded: true),
            saved("sk", start: "2026-12-11T09:00:00Z", end: "2026-12-11T10:00:00Z", skip: "over_driving_limit"),
            saved("done", start: "2026-12-10T10:00:00Z", end: "2026-12-10T11:00:00Z"),
            saved("ends-now", start: "2026-12-10T11:00:00Z", end: "2026-12-10T12:00:00Z"),
            saved("other", job: "car-2", start: "2026-12-11T09:00:00Z", end: "2026-12-11T10:00:00Z")
        ]
        let summary = EvTripSummary(trips: trips, jobID: "car-1", now: now)
        #expect(summary.next.map(\.stableKey) == ["ok:car-1"])
        #expect(summary.plannedCount == 1)
    }

    @Test("a trip under way still counts")
    func underWay() {
        let trip = saved("a", start: "2026-12-10T11:00:00Z", end: "2026-12-10T13:00:00Z")
        let summary = EvTripSummary(trips: [trip], jobID: "car-1", now: now)
        #expect(summary.plannedCount == 1)
    }

    @Test("next is ordered by start and capped at three, count is the total")
    func ordering() {
        let trips = [
            saved("d", start: "2026-12-14T09:00:00Z", end: "2026-12-14T10:00:00Z"),
            saved("b", start: "2026-12-12T09:00:00Z", end: "2026-12-12T10:00:00Z"),
            saved("a", start: "2026-12-11T09:00:00Z", end: "2026-12-11T10:00:00Z"),
            saved("c", start: "2026-12-13T09:00:00Z", end: "2026-12-13T10:00:00Z")
        ]
        let summary = EvTripSummary(trips: trips, jobID: "car-1", now: now)
        #expect(summary.next.map(\.stableKey) == ["a:car-1", "b:car-1", "c:car-1"])
        #expect(summary.plannedCount == 4)
    }

    @Test("unlocatedCount counts location_not_found trips that are not excluded or finished")
    func unlocated() {
        let trips = [
            saved("u1", start: "2026-12-11T09:00:00Z", end: "2026-12-11T10:00:00Z", skip: "location_not_found"),
            saved("u2", start: "2026-12-12T09:00:00Z", end: "2026-12-12T10:00:00Z", skip: "location_not_found"),
            saved(
                "ux", start: "2026-12-12T09:00:00Z", end: "2026-12-12T10:00:00Z",
                excluded: true, skip: "location_not_found"
            ),
            saved("ud", start: "2026-12-09T09:00:00Z", end: "2026-12-09T10:00:00Z", skip: "location_not_found"),
            saved(
                "uo", job: "car-2", start: "2026-12-12T09:00:00Z", end: "2026-12-12T10:00:00Z",
                skip: "location_not_found"
            ),
            saved("other-skip", start: "2026-12-12T09:00:00Z", end: "2026-12-12T10:00:00Z", skip: "over_driving_limit")
        ]
        let summary = EvTripSummary(trips: trips, jobID: "car-1", now: now)
        #expect(summary.unlocatedCount == 2)
        #expect(summary.plannedCount == 0)
        #expect(summary.next.isEmpty)
    }

    @Test("handles fractional-second timestamps")
    func fractional() {
        let trip = saved("f", start: "2026-12-11T09:00:00.000Z", end: "2026-12-11T10:00:00.000Z")
        let summary = EvTripSummary(trips: [trip], jobID: "car-1", now: now)
        #expect(summary.plannedCount == 1)
    }
}
