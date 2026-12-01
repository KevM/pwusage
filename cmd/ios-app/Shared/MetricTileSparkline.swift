import PWUsageCore
import SwiftUI

/// A subtle area-and-line sparkline drawn behind a metric tile's text, with an optional
/// dotted reference curve (such as the solar forecast) on the same vertical scale.
/// Uses quadratic midpoint smoothing so curves stay within `0 ... 1` without overshoot,
/// and softens on the leading edge where the tile's left-aligned labels sit.
struct MetricTileSparkline: View {
    let sparkline: PowerSparkline
    let tint: Color
    var isMuted = false

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let color = isMuted ? Color.secondary : tint
        let isDark = colorScheme == .dark
        let strokeOpacity = isMuted ? (isDark ? 0.20 : 0.16) : (isDark ? 0.30 : 0.24)
        let fillTopOpacity = isMuted ? (isDark ? 0.10 : 0.07) : (isDark ? 0.16 : 0.12)
        let fillBottomOpacity = isDark ? 0.02 : 0.01
        let referenceOpacity = isMuted ? (isDark ? 0.24 : 0.18) : (isDark ? 0.38 : 0.30)

        ZStack {
            if sparkline.values.count >= 2 {
                SparklineShape(values: sparkline.values, closed: true, widthFraction: sparkline.valuesSpan)
                    .fill(LinearGradient(
                        colors: [color.opacity(fillTopOpacity), color.opacity(fillBottomOpacity)],
                        startPoint: UnitPoint(x: 0.5, y: 0.34),
                        endPoint: .bottom
                    ))
                SparklineShape(values: sparkline.values, closed: false, widthFraction: sparkline.valuesSpan)
                    .stroke(
                        color.opacity(strokeOpacity),
                        style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round)
                    )
            }
            if let reference = sparkline.reference, reference.count >= 2 {
                SparklineShape(values: reference, closed: false)
                    .stroke(
                        color.opacity(referenceOpacity),
                        style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round, dash: [1, 4])
                    )
            }
        }
        .mask(leadingFadeMask)
        .accessibilityHidden(true)
    }

    private var leadingFadeMask: some View {
        LinearGradient(
            stops: [
                .init(color: .black.opacity(0.35), location: 0),
                .init(color: .black.opacity(0.7), location: 0.35),
                .init(color: .black, location: 0.7)
            ],
            startPoint: .leading,
            endPoint: .trailing
        )
    }
}

struct SparklineShape: Shape {
    let values: [Double]
    let closed: Bool
    var topFraction: CGFloat = 0.34
    var bottomFraction: CGFloat = 0.90
    var widthFraction: CGFloat = 1

    func path(in rect: CGRect) -> Path {
        guard values.count >= 2, rect.width > 0, rect.height > 0, widthFraction > 0 else { return Path() }
        let topY = rect.minY + rect.height * topFraction
        let bottomY = rect.minY + rect.height * bottomFraction
        let spanY = bottomY - topY
        let spanX = rect.width * min(max(widthFraction, 0), 1)
        let stepX = spanX / CGFloat(values.count - 1)

        let points = values.enumerated().map { index, value in
            let clamped = min(max(value, 0), 1)
            return CGPoint(
                x: rect.minX + CGFloat(index) * stepX,
                y: bottomY - CGFloat(clamped) * spanY
            )
        }

        var path = Path()
        path.move(to: points[0])
        if points.count == 2 {
            path.addLine(to: points[1])
        } else {
            for index in 1 ..< points.count - 1 {
                let current = points[index]
                let next = points[index + 1]
                let midpoint = CGPoint(x: (current.x + next.x) / 2, y: (current.y + next.y) / 2)
                path.addQuadCurve(to: midpoint, control: current)
            }
            if let last = points.last {
                path.addLine(to: last)
            }
        }
        if closed {
            path.addLine(to: CGPoint(x: rect.minX + spanX, y: rect.maxY))
            path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
            path.closeSubpath()
        }
        return path
    }
}
