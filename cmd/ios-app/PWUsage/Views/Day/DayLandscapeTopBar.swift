import PWUsageCore
import SwiftUI

/// Ultra-slim floating top chrome for full-bleed landscape mode: back button, date picker,
/// and inline metric toggle pills (or live scrub readout / zoom reset) in one 34 pt row.
struct DayLandscapeTopBar: View {
    let navTitle: String
    let dateAccessibilityLabel: String
    let isViewingToday: Bool
    let totals: DayEnergyTotals?
    @Binding var filter: DayChartFilter
    let readout: DayEnergyPresentation.Readout?
    let zoomedRangeText: String?
    let onBack: () -> Void
    let onOpenDatePicker: () -> Void
    let onJumpToToday: () -> Void
    let onResetZoom: () -> Void

    private struct PillItem: Identifiable {
        let series: DayChartSeries
        let symbol: String
        let value: String
        var id: DayChartSeries { series }
    }

    var body: some View {
        HStack(spacing: 8) {
            backButton
            dateButton
            if !isViewingToday, readout == nil {
                Button("Today", action: onJumpToToday)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Color.emphasis)
                    .buttonStyle(.plain)
            }
            Spacer(minLength: 6)
            trailingContent
        }
        .frame(maxWidth: .infinity, minHeight: 38, maxHeight: 38)
    }

    private var backButton: some View {
        Button(action: onBack) {
            Image(systemName: "chevron.left")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(.primary)
                .frame(width: 32, height: 32)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Back")
    }

    private var dateButton: some View {
        Button(action: onOpenDatePicker) {
            HStack(spacing: 4) {
                Text(navTitle)
                    .font(.headline)
                Image(systemName: "chevron.down")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
            .foregroundStyle(.primary)
            .padding(.horizontal, 4)
            .padding(.vertical, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(dateAccessibilityLabel)
        .accessibilityHint("Opens a calendar to pick a day")
    }

    @ViewBuilder private var trailingContent: some View {
        if let readout {
            inlineReadout(readout)
        } else {
            HStack(spacing: 6) {
                if let zoomedRangeText {
                    Text(zoomedRangeText)
                        .font(.caption2.weight(.medium).monospacedDigit())
                        .foregroundStyle(.secondary)
                    Button("Reset", action: onResetZoom)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Color.emphasis)
                        .buttonStyle(.plain)
                }
                if let totals {
                    metricPills(totals)
                }
            }
        }
    }

    private func inlineReadout(_ readout: DayEnergyPresentation.Readout) -> some View {
        HStack(spacing: 10) {
            Text(readout.time).font(.caption.weight(.semibold))
            ForEach(readout.values, id: \.series) { value in
                HStack(spacing: 3) {
                    Circle().fill(value.series.color).frame(width: 6, height: 6)
                    Text(value.text)
                }
            }
            if let forecast = readout.forecast {
                HStack(spacing: 3) {
                    Circle().fill(DayChartSeries.solar.color.opacity(0.55)).frame(width: 6, height: 6)
                    Text(forecast).foregroundStyle(.secondary)
                }
            }
            if let soc = readout.batterySoc {
                HStack(spacing: 3) {
                    Image(systemName: "battery.75percent")
                        .font(.caption2)
                        .foregroundStyle(TodayEnergyMetric.battery.tint)
                    Text(soc)
                }
            }
        }
        .font(.caption.monospacedDigit())
        .lineLimit(1)
    }

    private func metricPills(_ totals: DayEnergyTotals) -> some View {
        let gridNet = (totals.importWh - totals.exportWh) / 1000
        let batteryNet = (totals.dischargeWh - totals.chargeWh) / 1000
        let items = [
            PillItem(series: .usage, symbol: "house.fill",
                     value: TodayEnergyPresentation.energy(totals.loadWh / 1000)),
            PillItem(series: .solar, symbol: "sun.max.fill",
                     value: TodayEnergyPresentation.energy(totals.solarWh / 1000)),
            PillItem(series: .grid, symbol: "powerplug", value: TodayEnergyPresentation.signedEnergy(gridNet)),
            PillItem(series: .battery, symbol: "battery.100percent",
                     value: TodayEnergyPresentation.signedEnergy(batteryNet))
        ]
        return HStack(spacing: 6) {
            ForEach(items) { pill($0) }
        }
    }

    private func pill(_ item: PillItem) -> some View {
        let isOn = filter.visibleSeries.contains(item.series)
        let tint = item.series.color
        return Button {
            if isOn {
                filter.visibleSeries.remove(item.series)
            } else {
                filter.visibleSeries.insert(item.series)
            }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: item.symbol)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(tint)
                Text(item.value)
                    .font(.caption.weight(.semibold).monospacedDigit())
                    .foregroundStyle(.primary)
                    .lineLimit(1)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(tint.opacity(isOn ? 0.09 : 0.05)))
            .saturation(isOn ? 1 : 0.2)
            .opacity(isOn ? 1 : 0.45)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(item.series.rawValue) \(item.value)")
        .accessibilityValue(isOn ? "Shown on chart" : "Hidden on chart")
    }
}
