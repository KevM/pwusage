import Charts
import PWUsageCore
import SwiftUI

extension DayEnergyChart {
    func chartInteractionOverlay(_ proxy: ChartProxy) -> some View {
        GeometryReader { geometry in
            Color.clear
                .contentShape(Rectangle())
                .gesture(dragInteractionGesture(proxy: proxy, geometry: geometry))
                .onTapGesture(count: 2) {
                    if isZoomed { visibleRange = nil }
                }
        }
    }

    /// Locks on the first 14 pt of movement: fast horizontal flicks swipe between days with live tracking
    /// (never flashing the scrubber); deliberate drags scrub immediately; zoomed drags pan.
    private func dragInteractionGesture(proxy: ChartProxy, geometry: GeometryProxy) -> some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .onChanged { value in
                handleDragChanged(value, proxy: proxy, geometry: geometry)
            }
            .onEnded { value in
                handleDragEnded(value, proxy: proxy, geometry: geometry)
            }
    }

    private func handleDragChanged(
        _ value: DragGesture.Value,
        proxy: ChartProxy,
        geometry: GeometryProxy
    ) {
        if dragStartedAt == nil { dragStartedAt = Date() }
        let horizontal = value.translation.width
        let vertical = value.translation.height
        let elapsed = max(0.01, dragStartedAt.map { Date().timeIntervalSince($0) } ?? 0.01)

        if dragMode == .undecided {
            dragMode = resolveDragMode(horizontal: horizontal, vertical: vertical, elapsed: elapsed)
        }

        switch dragMode {
        case .swipingDay:
            selectedTime = nil
            swipe?.onChanged(horizontal)
        case .scrubbing:
            selectedTime = date(at: value.location, proxy: proxy, geometry: geometry)
        case .panning:
            panVisibleRange(horizontal: horizontal, proxy: proxy, geometry: geometry)
        case .undecided:
            break
        }
    }

    private func resolveDragMode(horizontal: CGFloat, vertical: CGFloat, elapsed: TimeInterval) -> ChartDragMode {
        if isZoomed {
            return abs(horizontal) > 6 ? .panning : .undecided
        }
        let distance = hypot(horizontal, vertical)
        if distance >= 14 {
            let speed = distance / elapsed
            return (speed > 320 && abs(horizontal) > abs(vertical) * 1.4) ? .swipingDay : .scrubbing
        }
        return elapsed >= 0.08 ? .scrubbing : .undecided
    }

    private func panVisibleRange(horizontal: CGFloat, proxy: ChartProxy, geometry: GeometryProxy) {
        let plotWidth = proxy.plotFrame.map { geometry[$0].width } ?? geometry.size.width
        guard plotWidth > 0 else { return }
        let base = panBaseRange ?? activeXDomain
        if panBaseRange == nil { panBaseRange = base }
        selectedTime = nil
        let fractionDelta = -Double(horizontal / plotWidth)
        visibleRange = DayChartZoom.pannedRange(from: base, bounds: fullXDomain, fractionDelta: fractionDelta)
    }

    private func handleDragEnded(
        _ value: DragGesture.Value,
        proxy: ChartProxy,
        geometry: GeometryProxy
    ) {
        let mode = dragMode
        dragMode = .undecided
        dragStartedAt = nil
        panBaseRange = nil

        switch mode {
        case .swipingDay:
            let horizontal = value.translation.width
            let momentum = value.predictedEndTranslation.width - horizontal
            let shouldCommit = abs(horizontal) > 55 || abs(momentum) > 80
            swipe?.onEnded(shouldCommit ? (horizontal > 0 ? -1 : 1) : 0)
        case .scrubbing:
            selectedTime = nil
        case .panning:
            break
        case .undecided:
            if isZoomed {
                selectedTime = selectedTime == nil
                    ? date(at: value.location, proxy: proxy, geometry: geometry)
                    : nil
            }
        }
    }

    var magnifyGesture: some Gesture {
        MagnifyGesture()
            .onChanged { value in
                let base = pinchBaseRange ?? activeXDomain
                if pinchBaseRange == nil { pinchBaseRange = base }
                selectedTime = nil
                dragMode = .undecided
                visibleRange = DayChartZoom.zoomedRange(
                    from: base,
                    bounds: fullXDomain,
                    magnification: value.magnification,
                    anchorFraction: Double(value.startAnchor.x)
                )
            }
            .onEnded { _ in
                pinchBaseRange = nil
            }
    }

    private func date(at globalLocation: CGPoint, proxy: ChartProxy, geometry: GeometryProxy) -> Date? {
        guard let frameAnchor = proxy.plotFrame else { return nil }
        let plotOriginX = geometry.frame(in: .global).minX + geometry[frameAnchor].minX
        return proxy.value(atX: globalLocation.x - plotOriginX, as: Date.self)
    }
}
