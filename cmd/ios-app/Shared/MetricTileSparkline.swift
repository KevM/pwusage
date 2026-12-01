import SwiftUI

/// A subtle area-and-line sparkline drawn behind a metric tile's text.
/// Uses quadratic midpoint smoothing so the curve stays within `0 ... 1` without overshoot,
/// and softens on the leading edge where the tile's left-aligned labels sit.
struct MetricTileSparkline: View {
    let values: [Double]
    let tint: Color
    var isMuted = false

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let color = isMuted ? Color.secondary : tint
        let isDark = colorScheme == .dark
        let strokeOpacity = isMuted ? (isDark ? 0.20 : 0.16) : (isDark ? 0.30 : 0.24)
        let fillTopOpacity = isMuted ? (isDark ? 0.10 : 0.07) : (isDark ? 0.16 : 0.12)
        let fillBottomOpacity = isDark ? 0.02 : 0.01

        ZStack {
            SparklineShape(values: values, closed: true)
                .fill(LinearGradient(
                    colors: [color.opacity(fillTopOpacity), color.opacity(fillBottomOpacity)],
                    startPoint: UnitPoint(x: 0.5, y: 0.34),
                    endPoint: .bottom
                ))
            SparklineShape(values: values, closed: false)
                .stroke(
                    color.opacity(strokeOpacity),
                    style: StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round)
                )
        }
        .mask(
            LinearGradient(
                stops: [
                    .init(color: .black.opacity(0.35), location: 0),
                    .init(color: .black.opacity(0.7), location: 0.35),
                    .init(color: .black, location: 0.7)
                ],
                startPoint: .leading,
                endPoint: .trailing
            )
        )
        .accessibilityHidden(true)
    }
}

struct SparklineShape: Shape {
    let values: [Double]
    let closed: Bool
    var topFraction: CGFloat = 0.34
    var bottomFraction: CGFloat = 0.90

    func path(in rect: CGRect) -> Path {
        guard values.count >= 2, rect.width > 0, rect.height > 0 else { return Path() }
        let topY = rect.minY + rect.height * topFraction
        let bottomY = rect.minY + rect.height * bottomFraction
        let spanY = bottomY - topY
        let stepX = rect.width / CGFloat(values.count - 1)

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
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
            path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
            path.closeSubpath()
        }
        return path
    }
}
