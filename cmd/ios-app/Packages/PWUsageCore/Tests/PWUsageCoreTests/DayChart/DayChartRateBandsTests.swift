import Foundation
@testable import PWUsageCore
import Testing

@Suite("Day chart rate bands")
struct DayChartRateBandsTests {
    private static let dayStart = Date(timeIntervalSince1970: 1_800_000_000)

    private static func at(_ hour: Int, _ minute: Int = 0) -> Date {
        dayStart.addingTimeInterval(Double(hour * 3600 + minute * 60))
    }

    /// Off-peak until 16:00, peak 16:00–21:00, off-peak after.
    private static func period(_ instant: Date) -> TariffPeriodName? {
        let hours = instant.timeIntervalSince(dayStart) / 3600
        return (16 ..< 21).contains(hours) ? .onPeak : .offPeak
    }

    @Test("Merges consecutive slots of one period into a band")
    func mergesRuns() {
        let bands = DayChartRateBands.bands(from: Self.dayStart, to: Self.at(24), period: Self.period)
        #expect(bands == [
            DayChartRateBand(start: Self.dayStart, end: Self.at(16), period: .offPeak),
            DayChartRateBand(start: Self.at(16), end: Self.at(21), period: .onPeak),
            DayChartRateBand(start: Self.at(21), end: Self.at(24), period: .offPeak)
        ])
    }

    @Test("A slot with no matching period breaks the band and leaves a gap")
    func unknownLeavesGap() {
        let bands = DayChartRateBands.bands(from: Self.dayStart, to: Self.at(2)) { instant in
            instant >= Self.at(1) && instant < Self.at(1, 30) ? nil : .offPeak
        }
        #expect(bands == [
            DayChartRateBand(start: Self.dayStart, end: Self.at(1), period: .offPeak),
            DayChartRateBand(start: Self.at(1, 30), end: Self.at(2), period: .offPeak)
        ])
    }

    @Test("No periods at all gives no bands")
    func nothingKnown() {
        #expect(DayChartRateBands.bands(from: Self.dayStart, to: Self.at(24)) { _ in nil }.isEmpty)
    }
}
