import SwiftUI

/// Today's battery state-of-charge sparkline (`0 ... 100%`) beside the Live power card's
/// battery percentage and icon. Hidden at accessibility text sizes so the reading keeps full width.
struct BatteryChargeSparkline: View {
    let values: [Double]
    var isMuted = false

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private let topFraction: CGFloat = 0.14
    private let bottomFraction: CGFloat = 0.86

    var body: some View {
        if !dynamicTypeSize.isAccessibilitySize, values.count >= 2 {
            sparklineCanvas
                .frame(minWidth: 48, maxWidth: 180, minHeight: 40, maxHeight: 44)
                .accessibilityHidden(true)
        }
    }

    private var sparklineCanvas: some View {
        let color = isMuted ? Color.secondary : Color.green
        let isDark = colorScheme == .dark
        let strokeOpacity = isMuted ? (isDark ? 0.30 : 0.25) : (isDark ? 0.65 : 0.55)
        let fillTopOpacity = isMuted ? (isDark ? 0.10 : 0.08) : (isDark ? 0.24 : 0.16)

        return GeometryReader { proxy in
            let size = proxy.size
            let lastValue = min(max(values.last ?? 0, 0), 1)
            let topY = size.height * topFraction
            let bottomY = size.height * bottomFraction
            let endY = bottomY - CGFloat(lastValue) * (bottomY - topY)

            ZStack {
                SparklineShape(
                    values: values, closed: true,
                    topFraction: topFraction, bottomFraction: bottomFraction
                )
                .fill(LinearGradient(
                    colors: [color.opacity(fillTopOpacity), .clear],
                    startPoint: UnitPoint(x: 0.5, y: topFraction),
                    endPoint: .bottom
                ))
                SparklineShape(
                    values: values, closed: false,
                    topFraction: topFraction, bottomFraction: bottomFraction
                )
                .stroke(
                    color.opacity(strokeOpacity),
                    style: StrokeStyle(lineWidth: 1.75, lineCap: .round, lineJoin: .round)
                )
            }
            .mask(leadingFadeMask)
            .overlay {
                Circle()
                    .fill(color.opacity(isMuted ? 0.45 : 0.9))
                    .frame(width: 5, height: 5)
                    .position(x: max(0, size.width - 2.5), y: endY)
            }
        }
    }

    private var leadingFadeMask: some View {
        LinearGradient(
            stops: [
                .init(color: .black.opacity(0.25), location: 0),
                .init(color: .black.opacity(0.75), location: 0.25),
                .init(color: .black, location: 0.55)
            ],
            startPoint: .leading,
            endPoint: .trailing
        )
    }
}
