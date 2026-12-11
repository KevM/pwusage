/// The part of the world a map should show. Lives in memory only, like the points it was made from.
public struct EvMapRegion: Equatable, Sendable {
    public let center: EvLatLng
    public let latitudeDelta: Double
    public let longitudeDelta: Double

    public init(center: EvLatLng, latitudeDelta: Double, longitudeDelta: Double) {
        self.center = center
        self.latitudeDelta = latitudeDelta
        self.longitudeDelta = longitudeDelta
    }
}

public enum EvMapFit {
    /// The padding added to the span of the points, as a factor of that span.
    static let padding = 1.35
    /// The smallest span shown, in degrees, so a lone point or a few close ones aren't zoomed to street level.
    static let minimumSpan = 0.02

    /// nil with no points. Adds 35% around the points and never spans less than 0.02 degrees. Latitude stays
    /// within the poles. Longitude takes the shorter way round the globe, so points on both sides of the 180
    /// degree meridian give a small span.
    public static func region(home: EvLatLng?, stops: [EvLatLng]) -> EvMapRegion? {
        let points = (home.map { [$0] } ?? []) + stops
        guard !points.isEmpty else { return nil }
        let latitudes = points.map(\.latitude)
        let minLat = latitudes.min() ?? 0
        let maxLat = latitudes.max() ?? 0
        let (centerLon, lonSpan) = longitudeArc(points.map(\.longitude))
        let latitudeDelta = min(180, max(minimumSpan, (maxLat - minLat) * padding))
        // Padding near a pole must not take the region past it.
        let reach = 90 - latitudeDelta / 2
        return EvMapRegion(
            center: EvLatLng(latitude: min(reach, max(-reach, (minLat + maxLat) / 2)), longitude: centerLon),
            latitudeDelta: latitudeDelta,
            longitudeDelta: min(360, max(minimumSpan, lonSpan * padding))
        )
    }

    /// The center and width of the shortest arc holding every longitude: the circle minus its widest empty gap.
    private static func longitudeArc(_ longitudes: [Double]) -> (center: Double, span: Double) {
        let sorted = longitudes.map(wrapped).sorted()
        var widestGap = sorted[0] + 360 - sorted[sorted.count - 1]
        var arcStart = sorted[0]
        for index in 1 ..< sorted.count where sorted[index] - sorted[index - 1] > widestGap {
            widestGap = sorted[index] - sorted[index - 1]
            arcStart = sorted[index]
        }
        let span = 360 - widestGap
        return (wrapped(arcStart + span / 2), span)
    }

    /// Longitude folded into [-180, 180).
    private static func wrapped(_ longitude: Double) -> Double {
        var value = (longitude + 180).truncatingRemainder(dividingBy: 360)
        if value < 0 { value += 360 }
        return value - 180
    }
}
