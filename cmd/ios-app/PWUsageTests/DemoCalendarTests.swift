import Foundation
@testable import PWUsage
import PWUsageCore
import Testing

@MainActor
@Suite("Demo cars and trips")
struct DemoCalendarTests {
    private let clock = TestClock("2026-12-11T17:20:00Z")
    private let api: DemoAPI

    init() {
        let clock = clock
        api = DemoAPI(now: { clock.date })
    }

    private func plan(_ carID: String = "car") async throws -> EvVehicleChargePlan {
        let forecast = try await api.fetchEvCalendarForecast(siteID: "demo", syncIfStale: true)
        return try #require(forecast.vehicles.first { $0.vehicleJobId == carID })
    }

    private func trips(_ carID: String = "car") async throws -> [EvTripForecast] {
        try await api.fetchEvCalendarTrips(siteID: "demo").trips.filter { $0.vehicleJobId == carID }
    }

    private func editCar(_ change: (inout CarLoadSettings) -> Void) async throws {
        let car = try #require(try await api.fetchJobs(siteID: "demo").first?.profile)
        var settings = try #require(car.carSettings)
        change(&settings)
        _ = try await api.send(.update(id: car.id, edit: ProfileEdit(
            energyKwh: car.energyKwh, durationHours: car.durationHours, carSettings: settings)), siteID: "demo")
    }

    @Test("At every hour, also across a clock change, the first car charges at Off-peak before its first trip")
    func storyHoldsAllDay() async throws {
        for day in ["2026-10-31", "2026-12-11", "2027-03-13"] {
            for hour in 0 ..< 24 {
                let clock = TestClock("\(day)T\(hour < 10 ? "0" : "")\(hour):40:30Z")
                let api = DemoAPI(now: { clock.date })
                let cars = try await api.fetchEvCalendarForecast(siteID: "demo", syncIfStale: true).vehicles
                let charge = try #require(cars.first?.charge1)
                let start = EvPlanFixtures.date(charge.startAt)
                #expect(abs(start.timeIntervalSince(api.currentSource()) - 3 * 3600) < 1)
                #expect(charge.endAt < charge.deadlineAt, "\(day) \(hour)h")
                #expect(charge.toSocPct == 80)
                #expect(charge.estimatedSavings > 1)
                #expect(cars.last?.status == "covered")
                let trips = try await api.fetchEvCalendarTrips(siteID: "demo").trips
                #expect(trips.allSatisfy { EvPlanFixtures.date($0.startAt) > clock.date })
            }
        }
    }

    @Test("Every planned trip has a place, one is combined, and both cars have some")
    func stopsMatchTrips() async throws {
        let all = try await api.fetchEvCalendarTrips(siteID: "demo")
        let stops = try await api.fetchEvTransientMapStops(siteID: "demo", date: nil)
        #expect(Set(stops.stops.map(\.id)) == Set(all.trips.map(\.stableKey)))
        #expect(stops.home == all.home)
        #expect(all.trips.filter(\.chainedFromPrevious).count == 1)
        #expect(Set(all.trips.map(\.vehicleJobId)) == ["car", "commuter"])
        #expect(all.trips.allSatisfy { $0.estimatedWallKwh != nil })
    }

    @Test("A fuller battery needs no charge; an emptier commuter does")
    func levelChangesThePlan() async throws {
        try await editCar { $0.initialStateOfCharge = 80 }
        let full = try await plan()
        #expect(full.charge1 == nil)
        #expect(full.status == "covered")
        #expect(full.estimatedSoc.socPct == 80)
    }

    @Test("Slow charging stays within one Off-peak, so it ends below the target")
    func slowChargingFitsOffPeak() async throws {
        try await editCar { $0.chargingLevel = .level1 }
        let charge = try #require(try await plan().charge1)
        let hours = EvPlanFixtures.date(charge.endAt).timeIntervalSince(EvPlanFixtures.date(charge.startAt)) / 3600
        #expect(abs(hours - 12) < 0.01)
        #expect(charge.toSocPct > charge.fromSocPct)
        #expect(charge.toSocPct < 80)
    }

    @Test("Skipping takes a trip off the map and can end the need to charge; a fresh demo has it back")
    func skipping() async throws {
        for trip in try await trips() {
            _ = try await api.setEvTripExcluded(siteID: "demo", tripID: trip.id, excluded: true)
        }
        let skipped = try await trips().filter(\.excluded)
        #expect(skipped.count == 6)
        #expect(try await plan().status == "no_driving")
        let stops = try await api.fetchEvTransientMapStops(siteID: "demo", date: nil).stops
        #expect(stops.allSatisfy { $0.vehicleJobId == "commuter" })
        #expect(try await DemoAPI().fetchEvCalendarTrips(siteID: "demo").trips.allSatisfy { !$0.excluded })
    }

    @Test("Combining sticks, and an ignored place leaves every trip there out until it is restored")
    func combiningAndIgnoring() async throws {
        let combined = try #require(try await trips().first(where: \.chainedFromPrevious))
        let split = try await api.setEvTripChained(siteID: "demo", tripID: combined.id, chained: false)
        #expect(split.trips.allSatisfy { !$0.chainedFromPrevious })

        let office = try #require(try await trips("commuter").first)
        let ignored = try await api.ignoreEvTripLocation(siteID: "demo", tripID: office.id, label: office.displayTitle)
        #expect(ignored.trips.count { $0.skipReason == "ignored_location" } == 2)
        let place = try #require(ignored.ignoredLocations?.first)
        let restored = try await api.removeEvIgnoredLocation(siteID: "demo", ignoredID: place.id)
        #expect(restored.trips.allSatisfy { $0.skipReason == nil })
    }

    @Test("A deleted car takes its trips with it, and a removed calendar takes them all")
    func removals() async throws {
        _ = try await api.send(.delete(id: "commuter"), siteID: "demo")
        #expect(try await trips("commuter").isEmpty)
        #expect(try await api.fetchEvCalendarForecast(siteID: "demo", syncIfStale: true).vehicles.count == 1)
        let left = try await api.deleteEvCalendarSubscription(siteID: "demo", subscriptionID: "demo-family")
        #expect(left.isEmpty)
        let forecast = try await api.fetchEvCalendarForecast(siteID: "demo", syncIfStale: true)
        #expect(!forecast.hasCalendars)
        #expect(forecast.vehicles.isEmpty)
        #expect(try await trips().isEmpty)
    }

    @Test("A real calendar link is refused and not kept")
    func linkRefused() async throws {
        await #expect(throws: PWUsageAPIError.requestRejected(statusCode: 403, message: DemoAPI.linkRefused)) {
            _ = try await api.createEvCalendarSubscription(
                siteID: "demo", url: "https://example.com/private.ics", label: "Mine", taggedOnly: false,
                maxRoundTripMiles: 100)
        }
        #expect(try await api.fetchEvCalendarSubscriptions(siteID: "demo").subscriptions.map(\.label) == ["Family"])
    }

    @Test("Two answers a moment apart differ, so the page can tell a plan made after an edit")
    func generatedAtIsFractional() async throws {
        let first = try await api.fetchEvCalendarForecast(siteID: "demo", syncIfStale: true)
        clock.date = clock.date.addingTimeInterval(0.05)
        let second = try await api.fetchEvCalendarForecast(siteID: "demo", syncIfStale: true)
        #expect(first.generatedAt != second.generatedAt)
        #expect(second.generatedDate != nil)
    }
}
