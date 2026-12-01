import Foundation

/// The health pass: for each calendar year of a site's whole stored history, capacity against the
/// reference, shade per season and daily ratios. Pure computation on the phone; results are cached
/// per completed year and nothing is synced.
public enum SolarHealthPass {
    /// Bumped when the pass changes what it computes, so cached years recompute.
    public static let version = 3

    public struct Context: Sendable {
        public let now: Date
        public var snowDays: Set<String>
        let cache: YearCache?

        public init(now: Date, snowDays: Set<String> = []) {
            self.init(now: now, snowDays: snowDays, cache: nil)
        }

        init(now: Date, snowDays: Set<String>, cache: YearCache?) {
            self.now = now
            self.snowDays = snowDays
            self.cache = cache
        }
    }

    struct YearCache: Sendable {
        let key: @Sendable (SolarHealthYearFit.Place, [(timestamp: Date, solarWh: Double)]) -> String
        let read: @Sendable (Int) -> SolarHealthYear?
        let store: @Sendable (SolarHealthYear) throws -> Void
    }

    /// The pass over `samples` (ascending). A completed year is read from `cache` when its key
    /// matches (reference, location, detector, pass version and the year's data); otherwise, and for
    /// the current year always, it is computed.
    public static func compute(
        samples: [(timestamp: Date, solarWh: Double)], place: SolarHealthYearFit.Place,
        context: Context, checkCancellation: () throws -> Void
    ) throws -> SolarHealthResult {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = place.timeZone
        let currentYear = calendar.component(.year, from: context.now)
        var years: [SolarHealthYear] = []
        var recomputed: [Int] = []
        var energyInputs: [Int: SolarHealthYearFit.ScaledEnergyInputs] = [:]
        var cachedClippedSlices: [Int: [(timestamp: Date, solarWh: Double)]] = [:]
        for slice in yearSlices(samples, calendar: calendar) {
            try checkCancellation()
            let samples = excludingSnow(
                from: slice.samples, days: context.snowDays, year: slice.year, calendar: calendar)
            let key = context.cache?.key(place, samples) ?? ""
            if slice.year < currentYear,
               let cached = context.cache?.read(slice.year),
               cached.key == key {
                if cached.hasClipping {
                    cachedClippedSlices[slice.year] = samples
                }
                years.append(cached)
                continue
            }
            let yearFit = try SolarHealthYearFit(
                samples: samples, place: place, checkCancellation: checkCancellation)
            if let inputs = yearFit?.scaledEnergyInputs {
                energyInputs[slice.year] = inputs
            }
            var year = try yearFit?.result(year: slice.year, checkCancellation: checkCancellation)
                ?? SolarHealthYear(
                    year: slice.year, key: key, clearDays: 0, capacity: nil, months: [], shade: [], dailyRatios: [])
            year.key = key
            if slice.year < currentYear { try context.cache?.store(year) }
            years.append(year)
            recomputed.append(slice.year)
        }
        let clipped = ClippedEnergy(fresh: energyInputs, cachedSlices: cachedClippedSlices, place: place)
        return try finish(
            years, place: place, recomputed: recomputed, clipped: clipped, checkCancellation: checkCancellation)
    }

    /// One year's computed health summary plus optional clip-aware inputs for cross-year normalization.
    public struct YearOutput: Codable, Equatable, Sendable {
        public let year: SolarHealthYear
        public let clippedInputs: SolarHealthYearFit.ScaledEnergyInputs?

        public init(year: SolarHealthYear, clippedInputs: SolarHealthYearFit.ScaledEnergyInputs? = nil) {
            self.year = year
            self.clippedInputs = clippedInputs
        }
    }

    /// Computes a single calendar year's health summary (and clip-aware inputs when clipped).
    public static func computeYear(
        year: Int,
        samples: [(timestamp: Date, solarWh: Double)],
        place: SolarHealthYearFit.Place,
        snowDays: Set<String> = [],
        checkCancellation: () throws -> Void = {}
    ) throws -> YearOutput {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = place.timeZone
        let filtered = excludingSnow(from: samples, days: snowDays, year: year, calendar: calendar)
        let yearFit = try SolarHealthYearFit(
            samples: filtered, place: place, checkCancellation: checkCancellation)
        let result = try yearFit?.result(year: year, checkCancellation: checkCancellation)
            ?? SolarHealthYear(
                year: year, key: "", clearDays: 0, capacity: nil, months: [], shade: [], dailyRatios: [])
        return YearOutput(year: result, clippedInputs: yearFit?.scaledEnergyInputs)
    }

    /// Combines per-year outputs into a full `SolarHealthResult`, normalizing detected references.
    public static func finishYears(
        _ outputs: [YearOutput],
        place: SolarHealthYearFit.Place,
        checkCancellation: () throws -> Void = {}
    ) throws -> SolarHealthResult {
        var energyInputs: [Int: SolarHealthYearFit.ScaledEnergyInputs] = [:]
        for output in outputs {
            if let inputs = output.clippedInputs {
                energyInputs[output.year.year] = inputs
            }
        }
        let ordered = outputs.map(\.year).sorted { $0.year < $1.year }
        let clipped = ClippedEnergy(fresh: energyInputs, cachedSlices: [:], place: place)
        return try finish(
            ordered, place: place, recomputed: ordered.map(\.year), clipped: clipped,
            checkCancellation: checkCancellation)
    }

    /// Clip-aware energy inputs per year: from this run's fits, or refitted from a cached year's samples.
    private struct ClippedEnergy {
        let fresh: [Int: SolarHealthYearFit.ScaledEnergyInputs]
        let cachedSlices: [Int: [(timestamp: Date, solarWh: Double)]]
        let place: SolarHealthYearFit.Place

        func inputs(
            for year: SolarHealthYear, checkCancellation: () throws -> Void
        ) throws -> SolarHealthYearFit.ScaledEnergyInputs? {
            guard year.hasClipping else { return nil }
            if let existing = fresh[year.year] { return existing }
            return try SolarHealthYearFit(
                samples: cachedSlices[year.year] ?? [], place: place, checkCancellation: checkCancellation)?
                .scaledEnergyInputs
        }
    }

    /// Scales detected-reference years to the best year, and keeps the newest clear day's clip-aware
    /// energy for an entered-panel site.
    private static func finish(
        _ years: [SolarHealthYear], place: SolarHealthYearFit.Place, recomputed: [Int], clipped: ClippedEnergy,
        checkCancellation: () throws -> Void
    ) throws -> SolarHealthResult {
        let scale = place.reference.source == .detected ? bestSiteFactor(years) : 1
        let scaledYears = try years.map { year -> SolarHealthYear in
            guard scale > 0, scale != 1, year.hasClipping else { return year.scaled(by: scale) }
            let expected = try clipped.inputs(for: year, checkCancellation: checkCancellation)?
                .expectedDailyKwh(referenceScale: scale)
            return year.scaled(by: scale, expectedDailyKwh: expected)
        }
        var result = SolarHealthResult(
            reference: place.reference, years: scaledYears, referenceScale: scale, recomputedYears: recomputed)
        if scale == 1, let latest = latestEnergyDay(scaledYears) {
            let inputs = try clipped.inputs(for: latest.year, checkCancellation: checkCancellation)
            result.latestDayEnergy = inputs?.only(day: latest.day)
        }
        return result
    }

    /// The newest clear day with both energies, the one Potential vs actual reports.
    private static func latestEnergyDay(_ years: [SolarHealthYear]) -> (year: SolarHealthYear, day: String)? {
        for year in years.reversed() {
            if let ratio = year.dailyRatios.last(where: { $0.expectedKwh != nil && $0.actualKwh != nil }) {
                return (year, ratio.day)
            }
        }
        return nil
    }

    private static func excludingSnow(
        from samples: [(timestamp: Date, solarWh: Double)], days: Set<String>, year: Int, calendar: Calendar
    ) -> [(timestamp: Date, solarWh: Double)] {
        let snowStarts = Set(days.compactMap { day -> Date? in
            guard day.hasPrefix("\(year)-") else { return nil }
            let parts = day.split(separator: "-")
            guard parts.count == 3, let month = Int(parts[1]), let day = Int(parts[2]) else { return nil }
            let noon = DateComponents(year: year, month: month, day: day, hour: 12)
            guard noon.isValidDate(in: calendar), let date = calendar.date(from: noon) else { return nil }
            return calendar.startOfDay(for: date)
        })
        guard !snowStarts.isEmpty else { return samples }
        return samples.filter { !snowStarts.contains(calendar.startOfDay(for: $0.timestamp)) }
    }

    /// Without entered faces the reference is the detected geometry at the site's best year.
    private static func bestSiteFactor(_ years: [SolarHealthYear]) -> Double {
        years.compactMap { year in
            year.clearDays >= SolarHealthYearFit.minYearClearDays ? year.capacity?.site : nil
        }.max() ?? 1
    }

    /// The samples of each site-local calendar year, in order.
    private static func yearSlices(
        _ samples: [(timestamp: Date, solarWh: Double)], calendar: Calendar
    ) -> [(year: Int, samples: [(timestamp: Date, solarWh: Double)])] {
        guard !samples.isEmpty else { return [] }
        let ordered = isSorted(samples) ? samples : samples.sorted { $0.timestamp < $1.timestamp }
        let first = calendar.component(.year, from: ordered[0].timestamp)
        let last = calendar.component(.year, from: ordered[ordered.count - 1].timestamp)
        var slices: [(year: Int, samples: [(timestamp: Date, solarWh: Double)])] = []
        var start = 0
        for year in first ... last {
            guard let end = calendar.date(from: DateComponents(year: year + 1)) else { continue }
            var stop = start
            while stop < ordered.count, ordered[stop].timestamp < end { stop += 1 }
            if stop > start { slices.append((year, Array(ordered[start ..< stop]))) }
            start = stop
        }
        return slices
    }
    private static func isSorted(_ samples: [(timestamp: Date, solarWh: Double)]) -> Bool {
        zip(samples, samples.dropFirst()).allSatisfy { $0.timestamp <= $1.timestamp }
    }
}
