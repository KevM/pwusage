#if canImport(FoundationEssentials)
    import FoundationEssentials
#else
    import Foundation
#endif

/// The hourly radiation columns of an Open-Meteo response.
public struct OpenMeteoWeatherHourly: Decodable, Sendable {
    public let time: [Double]
    public let ghi: [Double?]
    public let dni: [Double?]
    public let dhi: [Double?]
    enum CodingKeys: String, CodingKey {
        case time
        case ghi = "shortwave_radiation"
        case dni = "direct_normal_irradiance"
        case dhi = "diffuse_radiation"
    }

    public init(time: [Double], ghi: [Double?], dni: [Double?], dhi: [Double?]) {
        self.time = time
        self.ghi = ghi
        self.dni = dni
        self.dhi = dhi
    }
}

public struct OpenMeteoWeather: Decodable, Sendable {
    public let utcOffsetSeconds: Int
    public let units: [String: String]
    public let hourly: OpenMeteoWeatherHourly

    public init(utcOffsetSeconds: Int, units: [String: String], hourly: OpenMeteoWeatherHourly) {
        self.utcOffsetSeconds = utcOffsetSeconds
        self.units = units
        self.hourly = hourly
    }

    enum CodingKeys: String, CodingKey {
        case utcOffsetSeconds = "utc_offset_seconds"
        case units = "hourly_units"
        case hourly
    }

    /// Radiation labelled h is mean W/m² during [h−1h,h). UTC avoids DST ambiguities.
    public func intervals(
        layout: SolarLayout,
        location: SolarHomeLocation,
        window: DateInterval,
        siteTimeZone: TimeZone = .gmt
    ) throws -> [SolarForecastInterval] {
        try intervals(
            layout: layout, location: location, window: window, siteTimeZone: SiteTimeZone(siteTimeZone)
        )
    }

    /// Radiation labelled h is mean W/m² during [h−1h,h), using a `SiteTimeZone`.
    public func intervals(
        layout: SolarLayout,
        location: SolarHomeLocation,
        window: DateInterval,
        siteTimeZone: SiteTimeZone,
        retainingAdjacentDays: Bool = false
    ) throws -> [SolarForecastInterval] {
        let count = hourly.time.count
        let radiationFields = ["shortwave_radiation", "direct_normal_irradiance", "diffuse_radiation"]
        guard utcOffsetSeconds == 0, units["time"] == "unixtime",
              radiationFields.allSatisfy({ units[$0] == "W/m²" }),
              count > 0, count <= 240,
              hourly.ghi.count == count, hourly.dni.count == count, hourly.dhi.count == count,
              window.duration > 0 else { throw OpenMeteoClientError.invalidResponse }
        // Adjacent days allow elapsed balance projection and cache reuse after local midnight.
        // They are optional: only the requested hours must be complete.
        let retentionStart = siteTimeZone.startOfDay(
            addingDays: retainingAdjacentDays ? -1 : 0, to: window.start
        ).addingTimeInterval(-3600)
        let retentionEnd = retainingAdjacentDays
            ? siteTimeZone.startOfDay(addingDays: 1, to: window.end) : window.end
        var result: [SolarForecastInterval] = []
        for index in 0 ..< count {
            let stamp = hourly.time[index]
            guard stamp.isFinite, abs(stamp) < 100_000_000_000,
                  stamp.truncatingRemainder(dividingBy: 3600) == 0,
                  index == 0 || stamp - hourly.time[index - 1] == 3600 else {
                throw OpenMeteoClientError.invalidResponse
            }
            let end = Date(timeIntervalSince1970: stamp)
            let start = end.addingTimeInterval(-3600)
            guard end > retentionStart && start < retentionEnd else { continue }
            guard let ghi = hourly.ghi[index], let dni = hourly.dni[index], let dhi = hourly.dhi[index],
                  [ghi, dni, dhi].allSatisfy({ $0.isFinite && $0 >= 0 && $0 <= 2000 }) else {
                // Elapsed weather is retained for balance projection, never invented as zero.
                // Missing optional past data must not hide an otherwise complete future forecast.
                if end <= window.start { continue }
                if start >= window.end { break }
                throw OpenMeteoClientError.invalidResponse
            }
            let power = try OpenMeteoArrayModel.powerKw(
                at: start.addingTimeInterval(1800), radiation: .init(ghi: ghi, dni: dni, dhi: dhi),
                layout: layout, location: location
            )
            guard power.isFinite, power >= 0 else { throw OpenMeteoClientError.invalidResponse }
            result.append(SolarForecastInterval(periodStart: start, periodEnd: end, powerKw: power))
        }
        guard let first = result.first, let last = result.last,
              first.periodStart <= window.start, last.periodEnd >= window.end else {
            throw OpenMeteoClientError.invalidResponse
        }
        return result
    }
}
