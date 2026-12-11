import Foundation
import PWUsageCore

/// The sample home's calendar: ten days of made-up trips around Austin for its two cars, and the changes the
/// person makes to them. Dates are counted from today, so it never runs out. Every pin is a public place, and
/// "home" is a public park: nobody's address ships in the app.
struct DemoCalendar {
    static let familyCarID = "car"
    static let commuterID = "commuter"
    static let home = EvLatLng(latitude: 30.2985, longitude: -97.7050)
    static let reachDays = 10

    /// A trip as the demo writes it: how many days from today, and its hours in the home's time zone.
    private struct Entry {
        let id: Int
        let carID: String
        let title: String
        let day: Int
        let start: DateComponents
        let hours: Double
        let miles: Double
        let place: EvLatLng
        var isCombined = false
    }

    private static func at(_ hour: Int, _ minute: Int = 0) -> DateComponents {
        DateComponents(hour: hour, minute: minute)
    }

    private static func place(_ latitude: Double, _ longitude: Double) -> EvLatLng {
        EvLatLng(latitude: latitude, longitude: longitude)
    }

    private static let downtown = place(30.2678, -97.7429)
    private static let library = place(30.2657, -97.7518)

    private static let entries: [Entry] = [
        Entry(id: 1, carID: familyCarID, title: "Swim lessons", day: 1, start: at(10), hours: 1, miles: 7,
              place: place(30.2765, -97.7731)),
        Entry(id: 2, carID: familyCarID, title: "Farmers market", day: 1, start: at(11, 30), hours: 1, miles: 7,
              place: place(30.2679, -97.7474), isCombined: true),
        Entry(id: 3, carID: familyCarID, title: "Soccer game", day: 2, start: at(14), hours: 2, miles: 32,
              place: place(30.1935, -97.8790)),
        Entry(id: 4, carID: familyCarID, title: "Hike at McKinney Falls", day: 4, start: at(9, 30), hours: 3,
              miles: 26, place: place(30.1836, -97.7222)),
        Entry(id: 5, carID: familyCarID, title: "Story time", day: 5, start: at(15), hours: 1, miles: 10,
              place: library),
        Entry(id: 6, carID: familyCarID, title: "Picnic at Old Settlers Park", day: 7, start: at(13), hours: 2,
              miles: 38, place: place(30.5395, -97.6270)),
        Entry(id: 7, carID: commuterID, title: "Team day downtown", day: 1, start: at(8, 30), hours: 8, miles: 9,
              place: downtown),
        Entry(id: 8, carID: commuterID, title: "Airport pickup", day: 2, start: at(18), hours: 0.5, miles: 22,
              place: place(30.2026, -97.6668)),
        Entry(id: 9, carID: commuterID, title: "Team day downtown", day: 4, start: at(8, 30), hours: 8, miles: 9,
              place: downtown),
        Entry(id: 10, carID: commuterID, title: "Book club", day: 6, start: at(18, 30), hours: 2, miles: 10,
              place: library)
    ]

    private(set) var subscriptions: [EvCalendarSubscription] = [
        EvCalendarSubscription(
            id: "demo-family", siteId: DemoFixtures.site.id, label: "Family", urlHost: "calendar.example.com",
            taggedOnly: false, maxRoundTripMiles: 400, lastStatus: "ok")
    ]
    private(set) var ignored: [EvIgnoredLocation] = []
    private var excluded: [Int: Bool] = [:]
    private var combined: [Int: Bool] = [:]
    private var nextIgnoredID = 1

    // MARK: - Trips

    /// Every car's trips in order. `cars` are the home's current jobs, for their efficiency: a car deleted from
    /// the demo takes its trips with it.
    func trips(cars: [LoadProfile], now: Date) -> [EvTripForecast] {
        guard !subscriptions.isEmpty else { return [] }
        return Self.entries.compactMap { entry in
            guard let car = cars.first(where: { $0.id == entry.carID }),
                  let start = Self.start(of: entry, now: now) else { return nil }
            let isIgnored = ignored.contains { $0.label == entry.title }
            return EvTripForecast(
                id: entry.id, subscriptionId: "demo-family", vehicleJobId: entry.carID,
                eventUidHash: "demo-\(entry.id)", date: DemoFixtures.localDateText(start),
                startAt: Self.instant(start), endAt: Self.instant(start.addingTimeInterval(entry.hours * 3600)),
                displayTitle: entry.title, distanceMiles: entry.miles,
                estimatedWallKwh: Self.wallKwh(miles: entry.miles, car: car),
                chainedFromPrevious: combined[entry.id] ?? entry.isCombined,
                excluded: excluded[entry.id] ?? false, skipReason: isIgnored ? "ignored_location" : nil)
        }
        .sorted { $0.startAt < $1.startAt }
    }

    /// The places of the trips still planned, as the server answers them.
    func stops(cars: [LoadProfile], now: Date) -> [EvTransientMapStop] {
        trips(cars: cars, now: now).filter(Self.isPlanned).compactMap { trip in
            guard let entry = Self.entries.first(where: { $0.id == trip.id }) else { return nil }
            return EvTransientMapStop(
                eventUidHash: trip.eventUidHash, vehicleJobId: trip.vehicleJobId, date: trip.date,
                title: trip.displayTitle, latitude: entry.place.latitude, longitude: entry.place.longitude)
        }
    }

    static func isPlanned(_ trip: EvTripForecast) -> Bool { !trip.excluded && trip.skipReason == nil }

    private static func start(of entry: Entry, now: Date) -> Date? {
        let calendar = DemoFixtures.calendar
        guard let day = calendar.date(byAdding: .day, value: entry.day, to: calendar.startOfDay(for: now)),
              let hour = entry.start.hour, let minute = entry.start.minute else { return nil }
        return calendar.date(bySettingHour: hour, minute: minute, second: 0, of: day)
    }

    /// Energy from the wall for a drive, with the car's own efficiency.
    private static func wallKwh(miles: Double, car: LoadProfile) -> Double? {
        guard let settings = car.carSettings, let efficiency = settings.efficiencyMiPerKwh else { return nil }
        return miles / efficiency / (settings.chargingEfficiency ?? CarLoadSettings.defaultChargingEfficiency)
    }

    static func instant(_ date: Date) -> String { date.formatted(.iso8601) }

    // MARK: - Changes

    mutating func setExcluded(_ isExcluded: Bool, tripID: Int) { excluded[tripID] = isExcluded }

    mutating func setCombined(_ isCombined: Bool, tripID: Int) { combined[tripID] = isCombined }

    mutating func ignorePlace(ofTrip tripID: Int) {
        guard let entry = Self.entries.first(where: { $0.id == tripID }) else { return }
        ignorePlace(named: entry.title)
    }

    mutating func ignorePlace(named label: String) {
        guard !ignored.contains(where: { $0.label == label }) else { return }
        ignored.append(EvIgnoredLocation(id: nextIgnoredID, label: label, createdAt: Self.instant(Date())))
        nextIgnoredID += 1
    }

    mutating func restorePlace(id: Int) { ignored.removeAll { $0.id == id } }

    mutating func updateSubscription(id: String, label: String, taggedOnly: Bool, maxRoundTripMiles: Double) {
        subscriptions = subscriptions.map { old in
            guard old.id == id else { return old }
            return EvCalendarSubscription(
                id: old.id, siteId: old.siteId, label: label, urlHost: old.urlHost, taggedOnly: taggedOnly,
                maxRoundTripMiles: maxRoundTripMiles, lastStatus: old.lastStatus)
        }
    }

    mutating func removeSubscription(id: String) { subscriptions.removeAll { $0.id == id } }
}
