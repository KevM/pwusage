import SwiftUI

/// A totals tile that controls its line on the day chart. A tap turns the line off or back on; a
/// press held past a moment shows only that line, and it stays that way after letting go. Each tile
/// tracks its own press, so holding several tiles with several fingers keeps those lines together.
/// A tile whose line is hidden takes the muted tile style.
struct DayMetricToggleTile: View {
    let tile: MetricTile
    let series: DayChartSeries
    @Binding var visibility: DayChartVisibility

    @GestureState private var isHeld = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var isOn: Bool { visibility.isVisible(series) }

    var body: some View {
        styledTile
            .scaleEffect(isHeld ? 0.96 : 1)
            .animation(reduceMotion ? nil : .spring(duration: 0.2), value: isHeld)
            .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .gesture(holdGesture.exclusively(before: TapGesture().onEnded { update { $0.toggle(series) } }))
            .onChange(of: isHeld) { _, held in
                update { held ? $0.hold(series) : $0.release(series) }
            }
            .sensoryFeedback(.selection, trigger: visibility.shown.contains(series))
            .sensoryFeedback(.impact(weight: .light), trigger: isHeld) { _, held in held }
            .accessibilityAddTraits(.isToggle)
            .accessibilityValue(isOn ? "Shown on chart" : "Hidden from chart")
            .accessibilityAction { update { $0.toggle(series) } }
            .accessibilityAction(named: "Show only \(tile.title)") { update { $0.showOnly(series) } }
            .accessibilityIdentifier("day.tile.\(series.rawValue.lowercased())")
    }

    private var styledTile: MetricTile {
        var styled = tile
        styled.isMuted = !isOn
        return styled
    }

    /// Recognized once the press has lasted long enough, and active until the finger lifts; a drag or a
    /// scroll that steals the touch resets it too, so a hold can never stick.
    private var holdGesture: some Gesture {
        LongPressGesture(minimumDuration: 0.3)
            .sequenced(before: DragGesture(minimumDistance: 0))
            .updating($isHeld) { value, state, _ in
                if case .second(true, _) = value { state = true }
            }
    }

    private func update(_ change: (inout DayChartVisibility) -> Void) {
        withAnimation(reduceMotion ? nil : .easeInOut(duration: 0.2)) { change(&visibility) }
    }
}
