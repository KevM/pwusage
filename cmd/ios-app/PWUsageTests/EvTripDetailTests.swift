import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@Suite("A trip's detail line")
struct EvTripDetailTests {
    private func trip(
        excluded: Bool = false, skip: String? = nil, miles: Double? = 8.2, kwh: Double? = 2
    ) -> EvTripForecast {
        EvTripForecast(
            id: 1, subscriptionId: "s", vehicleJobId: "car-1", eventUidHash: "a", date: "2026-12-11",
            startAt: "2026-12-11T15:00:00Z", endAt: "2026-12-11T16:00:00Z", displayTitle: "Gym",
            distanceMiles: miles, estimatedWallKwh: kwh, chainedFromPrevious: false, excluded: excluded,
            skipReason: skip)
    }

    private let english = Locale(identifier: "en_US")

    @Test("A planned trip shows its start in the home's zone, miles and kWh")
    func planned() {
        #expect(trip().detail(timeZoneID: "America/Los_Angeles", locale: english) == "7:00\u{202F}AM · 8.2 mi · 2 kWh")
    }

    @Test("An excluded trip says so, and a skipped one gives its reason")
    func dimmed() {
        #expect(trip(excluded: true).detail(timeZoneID: "UTC", locale: english) == "3:00\u{202F}PM · Excluded")
        let located = trip(skip: "location_not_found").detail(timeZoneID: "UTC", locale: english)
        #expect(located == "3:00\u{202F}PM · Location not found")
    }

    @Test("A trip with no distance or energy shows just its start")
    func bare() {
        #expect(trip(miles: nil, kwh: nil).detail(timeZoneID: "UTC", locale: english) == "3:00\u{202F}PM")
    }
}

@MainActor
@Suite("The session a trips screen opened under")
struct EvTripsSessionTests {
    @Test("Current until sign-out, a home switch or a new sign-in")
    func current() {
        let coordinator = DashboardCoordinator(
            siteID: "site-1", api: NoCalendarAPI(), accountScopeID: "account", now: { Date() }, timerInterval: nil)
        let generation = coordinator.siteGeneration
        #expect(coordinator.isCurrentEvSession(siteID: "site-1", generation: generation))
        #expect(!coordinator.isCurrentEvSession(siteID: "site-2", generation: generation))
        #expect(!coordinator.isCurrentEvSession(siteID: "site-1", generation: generation + 1))
        coordinator.requiresSignIn = true
        #expect(!coordinator.isCurrentEvSession(siteID: "site-1", generation: generation))
    }
}
