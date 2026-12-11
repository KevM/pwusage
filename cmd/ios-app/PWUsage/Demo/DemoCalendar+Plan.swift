import Foundation
import PWUsageCore

/// The demo's stand-in for the server's charge planner. It answers from the car's own job and trips, so changing
/// the battery level or skipping a trip changes the advice, and it only ever plans one charge: a car whose
/// battery holds its trips needs none, and any other charges to its target from the next Off-peak start.
extension DemoCalendar {
    private static let level1Kw = 1.5
    private static let level2Kw = 9.0
    /// The demo's rates turn every twelve hours, so a charge must fit in one Off-peak.
    private static let offPeakHours = 12.0
    /// When the demo's Off-peak starts, counted from its source instant (see `DemoFixtures`).
    private static let offPeakDelay: TimeInterval = 3 * 3600

    /// `source` is the instant the demo's rates are counted from; `now` is when the answer is made.
    func forecast(cars: [LoadProfile], source: Date, now: Date) -> EvCalendarForecast {
        let trips = trips(cars: cars, now: now).filter(Self.isPlanned)
        let plans = subscriptions.isEmpty ? [] : cars.compactMap { car in
            plan(for: car, trips: trips.filter { $0.vehicleJobId == car.id }, source: source, now: now)
        }
        let charges = plans.compactMap(\.charge1)
        let kwh = charges.reduce(0) { $0 + $1.wallKwh }
        return EvCalendarForecast(
            siteId: DemoFixtures.site.id, timeZone: DemoFixtures.timeZone.identifier, currencyCode: "USD",
            hasCalendars: !subscriptions.isEmpty, subscriptions: subscriptions, lastSyncedAt: Self.instant(now),
            syncStatus: "ok", vehicles: plans,
            billSummary: EvCalendarBillSummary(
                hasPlannedCharges: !charges.isEmpty, totalPlannedWallKwh: kwh,
                totalEstimatedCost: charges.reduce(0) { $0 + $1.estimatedCost }, totalExportCushionKwh: 0,
                totalGridKwh: kwh, currencyCode: "USD"),
            // Fractional: the page tells a plan made before an edit from the one after by this time.
            generatedAt: now.formatted(.iso8601.year().month().day().timeZone(separator: .omitted)
                .time(includingFractionalSeconds: true)))
    }

    /// Nil for a car without an efficiency, such as one added in the demo: its page keeps the plain estimate.
    private func plan(
        for car: LoadProfile, trips: [EvTripForecast], source: Date, now: Date
    ) -> EvVehicleChargePlan? {
        guard let settings = car.carSettings, settings.efficiencyMiPerKwh != nil else { return nil }
        let floor = settings.comfortFloorPct ?? CarLoadSettings.defaultComfortFloorPct
        let efficiency = settings.chargingEfficiency ?? CarLoadSettings.defaultChargingEfficiency
        let driving = trips.reduce(0) { $0 + ($1.estimatedWallKwh ?? 0) }
        let usable = max(settings.initialStateOfCharge - floor, 0) / 100 * settings.capacityKwh / efficiency
        let charge = driving > usable ? charge(settings, trips: trips, source: source, now: now) : nil
        return EvVehicleChargePlan(
            vehicleJobId: car.id, vehicleName: car.name, capacityKwh: settings.capacityKwh,
            targetStateOfCharge: settings.targetStateOfCharge, comfortFloorPct: floor,
            estimatedSoc: EvVehicleCurrentSoc(
                socPct: settings.initialStateOfCharge, source: "manual", confidence: "anchored",
                recordedAt: Self.instant(now)),
            status: charge != nil ? "planned" : trips.isEmpty ? "no_driving" : "covered",
            mode: charge != nil ? "single_big_charge" : nil, total10DayWallKwh: driving,
            coveredDays: Self.reachDays, dailyTotals: Self.dailyTotals(trips), charge1: charge)
    }

    /// Nil for a car already at its target: there is nothing to add.
    private func charge(
        _ settings: CarLoadSettings, trips: [EvTripForecast], source: Date, now: Date
    ) -> EvPlannedChargeSession? {
        let efficiency = settings.chargingEfficiency ?? CarLoadSettings.defaultChargingEfficiency
        let wanted = (settings.targetStateOfCharge - settings.initialStateOfCharge) / 100
            * settings.capacityKwh / efficiency
        guard wanted > 0, let first = trips.first, let last = trips.last else { return nil }
        let power = settings.chargingLevel == .level1 ? Self.level1Kw : Self.level2Kw
        let kwh = min(wanted, power * Self.offPeakHours)
        let start = source.addingTimeInterval(Self.offPeakDelay)
        let end = start.addingTimeInterval(kwh / power * 3600)
        let cost = kwh * DemoFixtures.offPeak.buy
        let baseline = kwh * DemoFixtures.onPeak.buy
        return EvPlannedChargeSession(
            startAt: Self.instant(start), endAt: Self.instant(end), deadlineAt: first.startAt, wallKwh: kwh,
            fromSocPct: settings.initialStateOfCharge,
            toSocPct: settings.initialStateOfCharge + kwh * efficiency / settings.capacityKwh * 100,
            periodName: DemoFixtures.offPeak.name, estimatedCost: cost, baselineCost: baseline,
            estimatedSavings: baseline - cost, usesExportCushion: false, exportCushionKwh: 0, gridKwh: kwh,
            coveredThroughDate: last.date)
    }

    private static func dailyTotals(_ trips: [EvTripForecast]) -> [EvDailyDrivingTotal] {
        Dictionary(grouping: trips, by: \.date).map { date, trips in
            EvDailyDrivingTotal(
                date: date, totalWallKwh: trips.reduce(0) { $0 + ($1.estimatedWallKwh ?? 0) },
                tripCount: trips.count)
        }
        .sorted { $0.date < $1.date }
    }
}
