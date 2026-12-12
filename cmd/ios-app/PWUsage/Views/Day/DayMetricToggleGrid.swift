import PWUsageCore
import SwiftUI

/// Which series are currently toggled on for the day chart. Solar forecast follows Solar.
struct DayChartFilter: Equatable {
    var visibleSeries: Set<DayChartSeries> = Set(DayChartSeries.allCases)

    var showsSolarForecast: Bool { visibleSeries.contains(.solar) }

    static let all = DayChartFilter()
}

/// Compact grid of day totals that double as the chart's series toggles,
/// saving vertical space so the chart stays the star without scrolling.
struct DayMetricToggleGrid: View {
    let totals: DayEnergyTotals
    @Binding var filter: DayChartFilter
    var singleColumn = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private struct MetricItem: Identifiable {
        let series: DayChartSeries
        let symbol: String
        let value: String
        var id: DayChartSeries { series }
    }

    private var items: [MetricItem] {
        let gridNet = (totals.importWh - totals.exportWh) / 1000
        let batteryNet = (totals.dischargeWh - totals.chargeWh) / 1000
        return [
            MetricItem(series: .usage, symbol: "house.fill",
                       value: TodayEnergyPresentation.energy(totals.loadWh / 1000)),
            MetricItem(series: .solar, symbol: "sun.max.fill",
                       value: TodayEnergyPresentation.energy(totals.solarWh / 1000)),
            MetricItem(series: .grid, symbol: "powerplug", value: TodayEnergyPresentation.signedEnergy(gridNet)),
            MetricItem(
                series: .battery,
                symbol: "battery.100percent",
                value: TodayEnergyPresentation.signedEnergy(batteryNet)
            )
        ]
    }

    var body: some View {
        if singleColumn || dynamicTypeSize.isAccessibilitySize {
            VStack(spacing: singleColumn ? 6 : 8) {
                ForEach(items) { tile($0) }
            }
        } else {
            LazyVGrid(
                columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)],
                spacing: 8
            ) {
                ForEach(items) { tile($0) }
            }
        }
    }

    private func tile(_ item: MetricItem) -> some View {
        let isOn = filter.visibleSeries.contains(item.series)
        let tint = item.series.color
        return Button {
            if isOn {
                filter.visibleSeries.remove(item.series)
            } else {
                filter.visibleSeries.insert(item.series)
            }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: item.symbol)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(tint)
                    .frame(width: 18)
                VStack(alignment: .leading, spacing: 1) {
                    Text(item.series.rawValue)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(tint)
                    Text(item.value)
                        .font(.subheadline.weight(.semibold).monospacedDigit())
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, singleColumn ? 7 : 9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .fill(tint.opacity(isOn ? 0.08 : 0.05))
            )
            .saturation(isOn ? 1 : 0.2)
            .opacity(isOn ? 1 : 0.45)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(item.series.rawValue) \(item.value)")
        .accessibilityValue(isOn ? "Shown on chart" : "Hidden on chart")
        .accessibilityAddTraits(isOn ? [.isSelected] : [])
        .accessibilityHint("Toggles \(item.series.rawValue) on the chart")
    }
}
