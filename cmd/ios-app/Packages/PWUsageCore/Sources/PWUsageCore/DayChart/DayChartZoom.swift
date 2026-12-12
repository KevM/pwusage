import Foundation

/// Pure X-axis zoom and pan math for the day chart, clamped to the day's `[dayStart, axisEnd]` bounds.
public enum DayChartZoom {
    public static let minimumSpan: TimeInterval = 3600

    /// Zooms `base` by `magnification` around `anchorFraction` (`0 ... 1` across `base`), clamped to `bounds`.
    /// Returns `nil` when zoomed back out to at least 95% of the full bounds (snapping to full day).
    public static func zoomedRange(
        from base: ClosedRange<Date>,
        bounds: ClosedRange<Date>,
        magnification: Double,
        anchorFraction: Double = 0.5,
        minimumSpan: TimeInterval = Self.minimumSpan
    ) -> ClosedRange<Date>? {
        let totalSpan = bounds.upperBound.timeIntervalSince(bounds.lowerBound)
        guard totalSpan > minimumSpan, magnification > 0 else { return nil }

        let baseSpan = base.upperBound.timeIntervalSince(base.lowerBound)
        let targetSpan = max(minimumSpan, min(totalSpan, baseSpan / magnification))
        if targetSpan >= totalSpan * 0.95 { return nil }

        let clampedAnchor = min(max(anchorFraction, 0), 1)
        let anchorTime = base.lowerBound.addingTimeInterval(baseSpan * clampedAnchor)
        var start = anchorTime.addingTimeInterval(-targetSpan * clampedAnchor)
        var end = start.addingTimeInterval(targetSpan)

        if start < bounds.lowerBound {
            start = bounds.lowerBound
            end = min(bounds.upperBound, start.addingTimeInterval(targetSpan))
        } else if end > bounds.upperBound {
            end = bounds.upperBound
            start = max(bounds.lowerBound, end.addingTimeInterval(-targetSpan))
        }
        return start ... end
    }

    /// Pans `base` by `fractionDelta` of its own span (positive shifts later in the day, negative earlier),
    /// preserving the span width and clamping to `bounds`.
    public static func pannedRange(
        from base: ClosedRange<Date>,
        bounds: ClosedRange<Date>,
        fractionDelta: Double
    ) -> ClosedRange<Date> {
        let span = base.upperBound.timeIntervalSince(base.lowerBound)
        let shift = span * fractionDelta
        var start = base.lowerBound.addingTimeInterval(shift)
        var end = base.upperBound.addingTimeInterval(shift)

        if start < bounds.lowerBound {
            start = bounds.lowerBound
            end = min(bounds.upperBound, start.addingTimeInterval(span))
        } else if end > bounds.upperBound {
            end = bounds.upperBound
            start = max(bounds.lowerBound, end.addingTimeInterval(-span))
        }
        return start ... end
    }
}
