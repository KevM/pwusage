import PWUsageCore
import SwiftUI

extension DayEnergyView {
    var fallbackSwipeGesture: some Gesture {
        DragGesture(minimumDistance: 16, coordinateSpace: .global)
            .onChanged { value in
                let horizontal = value.translation.width
                let vertical = value.translation.height
                guard abs(horizontal) > abs(vertical) * 1.3 else { return }
                handleSwipeChanged(horizontal)
            }
            .onEnded { value in
                let horizontal = value.translation.width
                let vertical = value.translation.height
                let momentum = value.predictedEndTranslation.width - horizontal
                let isHorizontal = abs(horizontal) > abs(vertical) * 1.3
                let shouldCommit = isHorizontal && (abs(horizontal) > 55 || abs(momentum) > 80)
                handleSwipeEnded(shouldCommit ? (horizontal > 0 ? -1 : 1) : 0)
            }
    }

    func handleSwipeChanged(_ translation: CGFloat) {
        if translation < 0, isViewingToday {
            swipeOffset = translation * 0.2
        } else {
            swipeOffset = translation
        }
    }

    func handleSwipeEnded(_ delta: Int) {
        if delta == 0 || (delta > 0 && isViewingToday) {
            withAnimation(.snappy(duration: 0.22)) { swipeOffset = 0 }
            return
        }
        stepDay(by: delta)
    }

    var dayTransition: AnyTransition {
        let slide: AnyTransition = if transitionDirection < 0 {
            .asymmetric(insertion: .move(edge: .leading), removal: .move(edge: .trailing))
        } else if transitionDirection > 0 {
            .asymmetric(insertion: .move(edge: .trailing), removal: .move(edge: .leading))
        } else {
            .opacity
        }
        return slide.combined(with: .opacity)
    }

    func stepDay(by delta: Int) {
        if delta > 0, isViewingToday { return }
        guard let target = siteCalendar.date(byAdding: .day, value: delta, to: activeDayStart) else { return }
        transitionDirection = delta < 0 ? -1 : 1
        selectDay(target, animated: true)
    }

    func selectDay(_ date: Date, animated: Bool = false) {
        let dayStart = min(siteCalendar.startOfDay(for: date), todayStart)
        let nextValue: Date? = siteCalendar.isDate(dayStart, inSameDayAs: todayStart) ? nil : dayStart
        landscapeSelectedTime = nil
        landscapeVisibleRange = nil
        if !animated {
            transitionDirection = 0
            swipeOffset = 0
            selectedDayStart = nextValue
            return
        }
        withAnimation(.snappy(duration: 0.28)) {
            swipeOffset = 0
            selectedDayStart = nextValue
        }
    }

    func loadActiveAndAdjacentDays() async {
        let target = activeDayStart
        if !isViewingToday, dayCache[target] == nil {
            isLoadingPastDay = true
            let loaded = await coordinator.flowDay(for: target, timeZone: timeZone)
            guard !Task.isCancelled else { return }
            if let loaded { dayCache[target] = loaded }
            isLoadingPastDay = false
        } else {
            isLoadingPastDay = false
        }
        await prewarmAdjacentDays(around: target)
    }

    private func prewarmAdjacentDays(around dayStart: Date) async {
        let neighbors = [-1, 1].compactMap { offset -> Date? in
            guard let date = siteCalendar.date(byAdding: .day, value: offset, to: dayStart),
                  date < todayStart, dayCache[date] == nil else {
                return nil
            }
            return date
        }
        for neighbor in neighbors {
            guard !Task.isCancelled else { return }
            if let loaded = await coordinator.flowDay(for: neighbor, timeZone: timeZone) {
                dayCache[neighbor] = loaded
            }
        }
    }
}
